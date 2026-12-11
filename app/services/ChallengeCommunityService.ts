import { Types } from "mongoose";
import { IChallengeCommunityRepository } from "@/domain/repositories/IChallengeCommunityRepository";
import { getCache, setCache } from "@/infrastructure/memcached/memcachedClient";
import { publishReactionEvent } from "@/infrastructure/kafka/challengeReactionProducer";
import { Comment } from "@/infrastructure/database/models/challengeCommunityModel";
import Report, { REPORT_REASONS, ReportTarget } from "@/infrastructure/database/models/reportModel";
import NotificationService from "./NotificationService";
import { HttpError } from "../utils/httpError";
import { FieldErrors, oneOf, text } from "../utils/validate";

const FEED_TTL_SECONDS = 120;
const FEED_VERSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const GONE = 'This post is no longer available.';

const feedVersionKey = (challengeId: string) => `challenge:posts:version:${challengeId}`;

/**
 * Feed pages are cached under the challenge's current version. Changing the version makes every cached
 * page of that feed stale at once (memcached cannot delete keys by prefix).
 */
export async function invalidateChallengeFeed(challengeId: string | Types.ObjectId): Promise<void> {
    await setCache(feedVersionKey(String(challengeId)), Date.now(), FEED_VERSION_TTL_SECONDS);
}

/** The first words of a post or comment, for reports and the admin history. */
export function excerptOf(content: string, max = 280): string {
    const flat = content.replace(/\s+/g, ' ').trim();
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

const validId = (id: string) => Types.ObjectId.isValid(id) && String(new Types.ObjectId(id)) === id;

export default class ChallengeCommunityService {
    private communityRepo: IChallengeCommunityRepository;
    private notificationService?: NotificationService;

    constructor(
        communityRepo: IChallengeCommunityRepository,
        notificationService?: NotificationService
    ) {
        this.communityRepo = communityRepo;
        this.notificationService = notificationService;
    }

    /**
     * Creates a new community post inside a challenge.
     */
    public async createPost(userId: string, challengeId: string, content: string, imageUrl?: string) {
        if (!validId(challengeId)) throw new HttpError(404, 'not_found', 'This challenge does not exist.');
        const post = await this.communityRepo.createPost({
            userId: userId as any,
            challengeId: challengeId as any,
            content,
            image: imageUrl || undefined,
            reactionsCount: 0,
            commentsCount: 0,
        });

        await invalidateChallengeFeed(challengeId);
        return post;
    }

    /**
     * Fetches community posts for a challenge. Posts an admin hid are left out.
     * The page itself is shared through the cache; the reader's own reactions are added per request.
     */
    public async getChallengePosts(challengeId: string, userId: string, skip: number = 0, limit: number = 20) {
        if (!validId(challengeId)) throw new HttpError(404, 'not_found', 'This challenge does not exist.');
        const version = (await getCache<number>(feedVersionKey(challengeId))) ?? 0;
        const cacheKey = `challenge:posts:${challengeId}:v${version}:${skip}:${limit}`;
        let posts = await getCache<any[]>(cacheKey);

        if (!posts) {
            const rawPosts = await this.communityRepo.getChallengePosts(challengeId, skip, limit);
            posts = rawPosts.map((p) => ({
                _id: p._id,
                challengeId: p.challengeId,
                author: {
                    _id: (p.userId as any)?._id || p.userId,
                    username: (p.userId as any)?.username || 'User',
                    fullName: `${(p.userId as any)?.first_name || ''} ${(p.userId as any)?.last_name || ''}`.trim(),
                    profileImage: (p.userId as any)?.profile_image || '',
                },
                content: p.content,
                image: p.image || null,
                reactionsCount: p.reactionsCount || 0,
                commentsCount: p.commentsCount || 0,
                createdAt: p.createdAt,
            }));
            await setCache(cacheKey, posts, FEED_TTL_SECONDS);
        }

        const reactions = await this.communityRepo.getUserReactions(posts.map((p) => String(p._id)), userId);
        return posts.map((p) => ({ ...p, userReaction: reactions.get(String(p._id)) ?? null }));
    }

    /**
     * Adds a comment to a community post that members can still see.
     */
    public async addComment(userId: string, postId: string, content: string) {
        const post = await this.visiblePost(postId);
        const comment = await this.communityRepo.addComment({
            postId: postId as any,
            userId: userId as any,
            content,
        });

        await invalidateChallengeFeed(post.challengeId);

        // Notify post author (DB save + FCM push)
        if (this.notificationService) {
            const authorId = ((post.userId as any)?._id || post.userId).toString();
            await this.notificationService.notifyPostComment(
                authorId,
                userId,
                postId,
                post.challengeId.toString(),
                content
            );
        }

        return comment;
    }

    /**
     * Fetches the comments members can see on a post members can see.
     */
    public async getPostComments(postId: string) {
        await this.visiblePost(postId);
        return await this.communityRepo.getPostComments(postId);
    }

    /**
     * Toggles a reaction (like/fire/clap/muscle) on a post.
     * Streams reaction event to Kafka for high-scale asynchronous processing.
     */
    public async toggleReaction(userId: string, postId: string, reactionType: string = 'like') {
        const post = await this.visiblePost(postId);
        const result = await this.communityRepo.toggleReaction(postId, userId, reactionType);

        // Stream event asynchronously via Kafka
        await publishReactionEvent(postId, userId, reactionType);
        await invalidateChallengeFeed(post.challengeId);

        return result;
    }

    /**
     * A member flags a post or comment for the admins. Reporting the same item again updates the
     * reason; it never opens a second report, and a report an admin already closed stays closed.
     */
    public async report(reporterId: string, targetType: ReportTarget, targetId: string, body: Record<string, unknown> = {}) {
        const e = new FieldErrors();
        const reason = oneOf(e, 'reason', body.reason, REPORT_REASONS, { required: true });
        const note = text(e, 'note', body.note, { max: 500 });
        e.throwIfAny();

        const target = targetType === 'post' ? await this.visiblePost(targetId) : null;
        const comment: any = targetType === 'comment' ? await this.visibleComment(targetId) : null;
        const post: any = target ?? (await this.visiblePost(String(comment.postId)));
        const item: any = comment ?? post;
        const authorId = String((item.userId as any)?._id ?? item.userId);
        if (authorId === reporterId) {
            throw new HttpError(400, 'own_content', targetType === 'post' ? "You can't report your own post." : "You can't report your own comment.");
        }

        const key = { targetType, targetId: new Types.ObjectId(targetId), reporterId: new Types.ObjectId(reporterId) };
        const existing = await Report.findOne(key).select('_id').lean();
        await Report.updateOne(
            key,
            {
                $set: { reason, ...(note ? { note } : {}) },
                $setOnInsert: {
                    postId: post._id,
                    challengeId: post.challengeId,
                    authorId: new Types.ObjectId(authorId),
                    excerpt: excerptOf(item.content),
                    status: 'open',
                },
            },
            { upsert: true },
        );
        return { reported: true, alreadyReported: Boolean(existing) };
    }

    private async visiblePost(postId: string) {
        const post = validId(postId) ? await this.communityRepo.getPostById(postId) : null;
        if (!post || post.hiddenAt) throw new HttpError(404, 'not_found', GONE);
        return post;
    }

    private async visibleComment(commentId: string) {
        const comment = validId(commentId) ? await Comment.findById(commentId).lean() : null;
        if (!comment || comment.hiddenAt) throw new HttpError(404, 'not_found', 'This comment is no longer available.');
        return comment;
    }
}

