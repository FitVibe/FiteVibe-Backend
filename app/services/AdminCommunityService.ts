import { PipelineStage, Types } from 'mongoose';
import { Post, Comment, Reaction } from '@/infrastructure/database/models/challengeCommunityModel';
import Report, { ReportAction, ReportReason, ReportStatus, ReportTarget } from '@/infrastructure/database/models/reportModel';
import Notification from '@/infrastructure/database/models/notificationModel';
import User from '@/infrastructure/database/models/userModel';
import Challenge from '@/infrastructure/database/models/challengeModel';
import AuditService from './AuditService';
import { excerptOf, invalidateChallengeFeed } from './ChallengeCommunityService';
import { HttpError } from '../utils/httpError';
import { ListQuery, ListResult, SortSpec, listResult, searchFilter } from '../utils/listQuery';

export const ITEM_STATES = ['all', 'visible', 'hidden', 'reported'] as const;
export type ItemState = (typeof ITEM_STATES)[number];

export const REPORT_VIEWS = ['open', 'closed'] as const;
export type ReportView = (typeof REPORT_VIEWS)[number];

export const MODERATION_SORTS: Record<string, SortSpec> = {
    newest: { createdAt: -1, _id: -1 },
    oldest: { createdAt: 1, _id: 1 },
};

type Actor = { _id: Types.ObjectId | string };

export interface PersonView {
    _id: string;
    name: string;
    username: string;
    profileImage?: string;
}

interface ChallengeRef {
    _id: string;
    title: string;
}

interface HiddenView {
    at: Date;
    by: PersonView | null;
}

export interface ModerationPost {
    kind: 'post';
    _id: string;
    challenge: ChallengeRef | null;
    author: PersonView | null;
    content: string;
    image: string | null;
    reactionsCount: number;
    /** Comments members can see; hiddenComments counts the rest. */
    commentsCount: number;
    hiddenComments: number;
    openReports: number;
    hidden: HiddenView | null;
    createdAt: Date;
}

export interface ModerationComment {
    kind: 'comment';
    _id: string;
    post: { _id: string; excerpt: string; author: PersonView | null; hidden: boolean } | null;
    challenge: ChallengeRef | null;
    author: PersonView | null;
    content: string;
    openReports: number;
    hidden: HiddenView | null;
    createdAt: Date;
}

export interface ReportGroup {
    targetType: ReportTarget;
    targetId: string;
    status: ReportStatus;
    action: ReportAction | null;
    reports: number;
    reasons: Partial<Record<ReportReason, number>>;
    /** The latest notes members wrote, newest first. */
    notes: Array<{ text: string; at: Date; reporter: PersonView | null }>;
    firstAt: Date;
    lastAt: Date;
    resolvedAt: Date | null;
    resolvedBy: PersonView | null;
    /** The words as they were reported, for items since deleted. */
    excerpt: string;
    author: PersonView | null;
    challenge: ChallengeRef | null;
    /** The post or comment as it is now; null once deleted. */
    item: ModerationPost | ModerationComment | null;
}

const NO_POST = 'This post does not exist.';
const NO_COMMENT = 'This comment does not exist.';
const NOTES_SHOWN = 3;

const oid = (id: unknown) => new Types.ObjectId(String(id));
const isId = (id: unknown): id is string => typeof id === 'string' && Types.ObjectId.isValid(id) && String(new Types.ObjectId(id)) === id;
const label = (content: string) => excerptOf(content, 80);

/**
 * Admin moderation of challenge communities: every post and comment, newest first; hiding (members stop
 * seeing it, reversible), deleting, and the queue of member reports. Every decision is audited, and also
 * shows in the author's admin history.
 */
export default class AdminCommunityService {
    constructor(private readonly audit: AuditService) {}

    /* ── Reading ─────────────────────────────────────────────────────── */

    async listPosts(q: ListQuery, f: { state?: string; challengeId?: string; authorId?: string }): Promise<ListResult<ModerationPost>> {
        const match: Record<string, unknown> = await this.stateMatch('post', f.state);
        if (isId(f.challengeId)) match.challengeId = oid(f.challengeId);
        if (isId(f.authorId)) match.userId = oid(f.authorId);
        const { rows, total } = await this.page(Post, match, q);
        return listResult(await this.postViews(rows), total, q);
    }

    async listComments(q: ListQuery, f: { state?: string; challengeId?: string; postId?: string; authorId?: string }): Promise<ListResult<ModerationComment>> {
        const match: Record<string, unknown> = await this.stateMatch('comment', f.state);
        if (isId(f.postId)) match.postId = oid(f.postId);
        if (isId(f.authorId)) match.userId = oid(f.authorId);
        if (isId(f.challengeId)) {
            const postIds = await Post.distinct('_id', { challengeId: oid(f.challengeId) });
            match.postId = isId(f.postId) ? (postIds.some((id) => String(id) === f.postId) ? oid(f.postId) : null) : { $in: postIds };
        }
        const { rows, total } = await this.page(Comment, match, q);
        return listResult(await this.commentViews(rows), total, q);
    }

    async getPost(id: string): Promise<ModerationPost> {
        const post = await Post.findById(id).lean();
        if (!post) throw new HttpError(404, 'not_found', NO_POST);
        return (await this.postViews([post]))[0];
    }

    async getComment(id: string): Promise<ModerationComment> {
        const comment = await Comment.findById(id).lean();
        if (!comment) throw new HttpError(404, 'not_found', NO_COMMENT);
        return (await this.commentViews([comment]))[0];
    }

    /** Challenges that have posts, for the filter; most posts first. */
    async challengesWithPosts(): Promise<Array<ChallengeRef & { posts: number }>> {
        const grouped: Array<{ _id: Types.ObjectId; posts: number }> = await Post.aggregate([
            { $group: { _id: '$challengeId', posts: { $sum: 1 } } },
            // _id settles ties, so challenges with as many posts keep one order between calls.
            { $sort: { posts: -1, _id: 1 } },
            { $limit: 200 },
        ]);
        const titles = await this.challenges(grouped.map((g) => g._id));
        return grouped.map((g) => ({ _id: String(g._id), title: titles.get(String(g._id))?.title ?? '', posts: g.posts }));
    }

    /**
     * Reports grouped by the post or comment they are about. Open: most reported first, then the one
     * waiting longest. Closed: most recently decided first.
     */
    async listReports(q: Pick<ListQuery, 'skip' | 'limit'>, view: ReportView): Promise<ListResult<ReportGroup>> {
        const open = view === 'open';
        const pipeline: PipelineStage[] = [
            { $match: open ? { status: 'open' } : { status: { $ne: 'open' } } },
            // Every sort here ends with _id, so ties keep one order: the notes inside a group, and
            // the groups across pages (otherwise an item could show on two pages, or on none).
            { $sort: { createdAt: 1, _id: 1 } },
            {
                $group: {
                    _id: open
                        ? { targetType: '$targetType', targetId: '$targetId' }
                        : { targetType: '$targetType', targetId: '$targetId', status: '$status', action: '$action' },
                    reports: { $sum: 1 },
                    reasons: { $push: '$reason' },
                    notes: { $push: { text: '$note', at: '$createdAt', reporterId: '$reporterId' } },
                    firstAt: { $min: '$createdAt' },
                    lastAt: { $max: '$createdAt' },
                    excerpt: { $last: '$excerpt' },
                    authorId: { $first: '$authorId' },
                    challengeId: { $first: '$challengeId' },
                    status: { $first: '$status' },
                    action: { $last: '$action' },
                    resolvedAt: { $max: '$resolvedAt' },
                    resolvedBy: { $last: '$resolvedBy' },
                },
            },
            { $sort: open ? { reports: -1, firstAt: 1, _id: 1 } : { resolvedAt: -1, lastAt: -1, _id: 1 } },
            { $facet: { rows: [{ $skip: q.skip }, { $limit: q.limit }], total: [{ $count: 'n' }] } },
        ];
        const [result] = await Report.aggregate(pipeline);
        const groups: any[] = result?.rows ?? [];
        const total: number = result?.total?.[0]?.n ?? 0;

        const postIds = groups.filter((g) => g._id.targetType === 'post').map((g) => g._id.targetId);
        const commentIds = groups.filter((g) => g._id.targetType === 'comment').map((g) => g._id.targetId);
        const [posts, comments] = await Promise.all([
            Post.find({ _id: { $in: postIds } }).lean(),
            Comment.find({ _id: { $in: commentIds } }).lean(),
        ]);
        const [postViews, commentViews] = await Promise.all([this.postViews(posts), this.commentViews(comments)]);
        const items = new Map<string, ModerationPost | ModerationComment>([
            ...postViews.map((v) => [v._id, v] as const),
            ...commentViews.map((v) => [v._id, v] as const),
        ]);

        const notesOf = (g: any) =>
            (g.notes as Array<{ text?: string; at: Date; reporterId: Types.ObjectId }>)
                .filter((n) => n.text && n.text.trim())
                .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
                .slice(0, NOTES_SHOWN);
        const [people, challenges] = await Promise.all([
            this.people(groups.flatMap((g) => [g.authorId, g.resolvedBy, ...notesOf(g).map((n) => n.reporterId)])),
            this.challenges(groups.map((g) => g.challengeId)),
        ]);

        const items_ = groups.map((g): ReportGroup => {
            const reasons: Partial<Record<ReportReason, number>> = {};
            for (const r of g.reasons as ReportReason[]) reasons[r] = (reasons[r] ?? 0) + 1;
            return {
                targetType: g._id.targetType,
                targetId: String(g._id.targetId),
                status: g.status,
                action: g.action ?? null,
                reports: g.reports,
                reasons,
                notes: notesOf(g).map((n) => ({ text: n.text as string, at: n.at, reporter: people.get(String(n.reporterId)) ?? null })),
                firstAt: g.firstAt,
                lastAt: g.lastAt,
                resolvedAt: g.resolvedAt ?? null,
                resolvedBy: g.resolvedBy ? people.get(String(g.resolvedBy)) ?? null : null,
                excerpt: g.excerpt,
                author: people.get(String(g.authorId)) ?? null,
                challenge: challenges.get(String(g.challengeId)) ?? null,
                item: items.get(String(g._id.targetId)) ?? null,
            };
        });
        return listResult(items_, total, q);
    }

    /** Posts and comments with open reports, counted once each. */
    async openReportCount(): Promise<number> {
        const [row] = await Report.aggregate([{ $match: { status: 'open' } }, { $group: { _id: '$targetId' } }, { $count: 'n' }]);
        return row?.n ?? 0;
    }

    /* ── Posts ───────────────────────────────────────────────────────── */

    /** Members stop seeing the post and its comments. Settles open reports on it as hidden. */
    async hidePost(actor: Actor, id: string): Promise<ModerationPost> {
        const post = await this.findPost(id);
        const changed = await Post.updateOne({ _id: post._id, hiddenAt: null }, { $set: { hiddenAt: new Date(), hiddenBy: oid(actor._id) } });
        if (changed.modifiedCount) {
            await invalidateChallengeFeed(post.challengeId);
            await this.record(actor, 'community.post_hidden', 'post', post);
        }
        await this.settleReports(actor, { targetType: 'post', targetId: post._id }, 'hidden');
        return this.getPost(id);
    }

    /** With reopenReports (an undo right after hiding), the reports that hiding closed go back to the queue. */
    async restorePost(actor: Actor, id: string, opts: { reopenReports?: boolean } = {}): Promise<ModerationPost> {
        const post = await this.findPost(id);
        const changed = await Post.updateOne({ _id: post._id, hiddenAt: { $ne: null } }, { $set: { hiddenAt: null }, $unset: { hiddenBy: 1 } });
        if (changed.modifiedCount) {
            if (opts.reopenReports) await this.reopenReports('post', post._id, post.hiddenAt);
            await invalidateChallengeFeed(post.challengeId);
            await this.record(actor, 'community.post_restored', 'post', post);
        }
        return this.getPost(id);
    }

    /** Deletes the post with its comments, reactions and the notifications about it. */
    async deletePost(actor: Actor, id: string): Promise<void> {
        const post = await this.findPost(id);
        const comments = await Comment.countDocuments({ postId: post._id });
        await Promise.all([
            Comment.deleteMany({ postId: post._id }),
            Reaction.deleteMany({ postId: post._id }),
            Notification.deleteMany({ 'metadata.postId': String(post._id) }),
        ]);
        await Post.deleteOne({ _id: post._id });
        // Reports on the post and on its comments are settled: everything they were about is gone.
        await this.settleReports(actor, { postId: post._id }, 'deleted');
        await invalidateChallengeFeed(post.challengeId);
        await this.record(actor, 'community.post_deleted', 'post', post, comments ? { comments: { from: comments, to: 0 } } : undefined);
    }

    /* ── Comments ────────────────────────────────────────────────────── */

    async hideComment(actor: Actor, id: string): Promise<ModerationComment> {
        const comment = await this.findComment(id);
        const changed = await Comment.updateOne({ _id: comment._id, hiddenAt: null }, { $set: { hiddenAt: new Date(), hiddenBy: oid(actor._id) } });
        if (changed.modifiedCount) {
            await this.countComment(comment.postId, -1);
            await this.record(actor, 'community.comment_hidden', 'comment', comment);
        }
        await this.settleReports(actor, { targetType: 'comment', targetId: comment._id }, 'hidden');
        return this.getComment(id);
    }

    async restoreComment(actor: Actor, id: string, opts: { reopenReports?: boolean } = {}): Promise<ModerationComment> {
        const comment = await this.findComment(id);
        const changed = await Comment.updateOne(
            { _id: comment._id, hiddenAt: { $ne: null } },
            { $set: { hiddenAt: null }, $unset: { hiddenBy: 1 } },
        );
        if (changed.modifiedCount) {
            if (opts.reopenReports) await this.reopenReports('comment', comment._id, comment.hiddenAt);
            await this.countComment(comment.postId, 1);
            await this.record(actor, 'community.comment_restored', 'comment', comment);
        }
        return this.getComment(id);
    }

    async deleteComment(actor: Actor, id: string): Promise<void> {
        const comment = await this.findComment(id);
        const removed = await Comment.deleteOne({ _id: comment._id });
        // A hidden comment was already taken off the post's count.
        if (removed.deletedCount && !comment.hiddenAt) await this.countComment(comment.postId, -1);
        await this.settleReports(actor, { targetType: 'comment', targetId: comment._id }, 'deleted');
        await this.record(actor, 'community.comment_deleted', 'comment', comment);
    }

    /* ── Reports ─────────────────────────────────────────────────────── */

    /**
     * The admin looked and keeps the item: its open reports close as dismissed. Reports are looked up
     * before the item, so open reports left on an item that no longer exists can still be cleared.
     */
    async dismissReports(actor: Actor, targetType: ReportTarget, id: string): Promise<{ dismissed: number }> {
        const targetId = oid(id);
        const sample = await Report.findOne({ targetType, targetId, status: 'open' }).select('excerpt authorId').lean();
        if (!sample) {
            // Nothing open: a missing item answers 404 like the other actions; an existing one, 409.
            if (targetType === 'post') await this.findPost(id);
            else await this.findComment(id);
            throw new HttpError(409, 'no_open_reports', 'There are no open reports on this item.');
        }
        const result = await Report.updateMany(
            { targetType, targetId, status: 'open' },
            { $set: { status: 'dismissed', resolvedBy: oid(actor._id), resolvedAt: new Date() } },
        );
        await this.audit.record({
            actorId: actor._id,
            action: 'community.reports_dismissed',
            targetType,
            targetId,
            targetLabel: label(sample.excerpt),
            relatedUserId: sample.authorId,
            changes: { reports: { from: result.modifiedCount, to: 0 } },
        });
        return { dismissed: result.modifiedCount };
    }

    /* ── Helpers ─────────────────────────────────────────────────────── */

    private async stateMatch(kind: ReportTarget, state?: string): Promise<Record<string, unknown>> {
        const s: ItemState = (ITEM_STATES as readonly string[]).includes(String(state)) ? (state as ItemState) : 'all';
        if (s === 'visible') return { hiddenAt: null };
        if (s === 'hidden') return { hiddenAt: { $ne: null } };
        if (s === 'reported') return { _id: { $in: await Report.distinct('targetId', { targetType: kind, status: 'open' }) } };
        return {};
    }

    /** One page of posts or comments; search matches the words or the author's name. */
    private async page(model: typeof Post | typeof Comment, match: Record<string, unknown>, q: ListQuery) {
        const pipeline: PipelineStage[] = [{ $match: match }];
        if (q.search) {
            pipeline.push(
                {
                    $lookup: {
                        from: 'users',
                        localField: 'userId',
                        foreignField: '_id',
                        as: '_author',
                        pipeline: [{ $project: { username: 1, first_name: 1, last_name: 1 } }],
                    },
                },
                { $match: searchFilter(q.search, ['content', '_author.username', '_author.first_name', '_author.last_name']) },
            );
        }
        pipeline.push(
            { $sort: q.sort },
            { $facet: { rows: [{ $skip: q.skip }, { $limit: q.limit }, { $project: { _author: 0 } }], total: [{ $count: 'n' }] } },
        );
        const [result] = await (model as any).aggregate(pipeline);
        return { rows: (result?.rows ?? []) as any[], total: (result?.total?.[0]?.n ?? 0) as number };
    }

    private async postViews(rows: any[]): Promise<ModerationPost[]> {
        if (rows.length === 0) return [];
        const ids = rows.map((r) => r._id);
        const [people, challenges, reports, hiddenComments] = await Promise.all([
            this.people(rows.flatMap((r) => [r.userId, r.hiddenBy])),
            this.challenges(rows.map((r) => r.challengeId)),
            this.openReportCounts('post', ids),
            this.countBy(Comment, { postId: { $in: ids }, hiddenAt: { $ne: null } }, '$postId'),
        ]);
        return rows.map((r) => ({
            kind: 'post',
            _id: String(r._id),
            challenge: challenges.get(String(r.challengeId)) ?? null,
            author: people.get(String(r.userId)) ?? null,
            content: r.content,
            image: r.image || null,
            reactionsCount: r.reactionsCount ?? 0,
            commentsCount: r.commentsCount ?? 0,
            hiddenComments: hiddenComments.get(String(r._id)) ?? 0,
            openReports: reports.get(String(r._id)) ?? 0,
            hidden: r.hiddenAt ? { at: r.hiddenAt, by: people.get(String(r.hiddenBy)) ?? null } : null,
            createdAt: r.createdAt,
        }));
    }

    private async commentViews(rows: any[]): Promise<ModerationComment[]> {
        if (rows.length === 0) return [];
        const posts: any[] = await Post.find({ _id: { $in: rows.map((r) => r.postId) } })
            .select('content userId challengeId hiddenAt')
            .lean();
        const postById = new Map(posts.map((p) => [String(p._id), p]));
        const [people, challenges, reports] = await Promise.all([
            this.people([...rows.flatMap((r) => [r.userId, r.hiddenBy]), ...posts.map((p) => p.userId)]),
            this.challenges(posts.map((p) => p.challengeId)),
            this.openReportCounts('comment', rows.map((r) => r._id)),
        ]);
        return rows.map((r) => {
            const post = postById.get(String(r.postId));
            return {
                kind: 'comment',
                _id: String(r._id),
                post: post
                    ? { _id: String(post._id), excerpt: excerptOf(post.content, 140), author: people.get(String(post.userId)) ?? null, hidden: Boolean(post.hiddenAt) }
                    : null,
                challenge: post ? challenges.get(String(post.challengeId)) ?? null : null,
                author: people.get(String(r.userId)) ?? null,
                content: r.content,
                openReports: reports.get(String(r._id)) ?? 0,
                hidden: r.hiddenAt ? { at: r.hiddenAt, by: people.get(String(r.hiddenBy)) ?? null } : null,
                createdAt: r.createdAt,
            };
        });
    }

    private async people(ids: unknown[]): Promise<Map<string, PersonView>> {
        const unique = [...new Set(ids.filter(Boolean).map(String))].filter((id) => Types.ObjectId.isValid(id));
        if (unique.length === 0) return new Map();
        const users: any[] = await User.find({ _id: { $in: unique.map(oid) } })
            .select('username first_name last_name profile_image')
            .lean();
        return new Map(
            users.map((u) => [
                String(u._id),
                {
                    _id: String(u._id),
                    name: `${u.first_name ?? ''} ${u.last_name ?? ''}`.trim() || u.username,
                    username: u.username,
                    profileImage: u.profile_image || undefined,
                },
            ]),
        );
    }

    private async challenges(ids: unknown[]): Promise<Map<string, ChallengeRef>> {
        const unique = [...new Set(ids.filter(Boolean).map(String))];
        if (unique.length === 0) return new Map();
        const rows: any[] = await Challenge.find({ _id: { $in: unique.map(oid) } }).select('title').lean();
        return new Map(rows.map((c) => [String(c._id), { _id: String(c._id), title: c.title }]));
    }

    private openReportCounts(targetType: ReportTarget, ids: Types.ObjectId[]) {
        return this.countBy(Report, { targetType, targetId: { $in: ids }, status: 'open' }, '$targetId');
    }

    private async countBy(model: any, match: Record<string, unknown>, key: string): Promise<Map<string, number>> {
        const rows: Array<{ _id: Types.ObjectId; n: number }> = await model.aggregate([{ $match: match }, { $group: { _id: key, n: { $sum: 1 } } }]);
        return new Map(rows.map((r) => [String(r._id), r.n]));
    }

    private async findPost(id: string): Promise<any> {
        const post = isId(id) ? await Post.findById(id).lean() : null;
        if (!post) throw new HttpError(404, 'not_found', NO_POST);
        return post;
    }

    private async findComment(id: string): Promise<any> {
        const comment = isId(id) ? await Comment.findById(id).lean() : null;
        if (!comment) throw new HttpError(404, 'not_found', NO_COMMENT);
        return comment;
    }

    /** Keeps a post's comment count equal to the comments members can see, and refreshes the feed. */
    private async countComment(postId: Types.ObjectId, delta: 1 | -1) {
        const filter = delta < 0 ? { _id: postId, commentsCount: { $gt: 0 } } : { _id: postId };
        await Post.updateOne(filter, { $inc: { commentsCount: delta } });
        const post = await Post.findById(postId).select('challengeId').lean();
        if (post) await invalidateChallengeFeed(post.challengeId);
    }

    /** Reports closed by the hide that happened at hiddenAt (and none decided earlier) are open again. */
    private async reopenReports(targetType: ReportTarget, targetId: Types.ObjectId, hiddenAt: Date | null) {
        if (!hiddenAt) return;
        await Report.updateMany(
            { targetType, targetId, status: 'actioned', action: 'hidden', resolvedAt: { $gte: hiddenAt } },
            { $set: { status: 'open' }, $unset: { action: 1, resolvedBy: 1, resolvedAt: 1 } },
        );
    }

    private async settleReports(actor: Actor, match: Record<string, unknown>, action: ReportAction) {
        await Report.updateMany(
            { ...match, status: 'open' },
            { $set: { status: 'actioned', action, resolvedBy: oid(actor._id), resolvedAt: new Date() } },
        );
    }

    private async record(
        actor: Actor,
        action: 'community.post_hidden' | 'community.post_restored' | 'community.post_deleted' | 'community.comment_hidden' | 'community.comment_restored' | 'community.comment_deleted',
        targetType: ReportTarget,
        item: { _id: Types.ObjectId; content: string; userId: Types.ObjectId },
        changes?: Record<string, { from: unknown; to: unknown }>,
    ) {
        await this.audit.record({
            actorId: actor._id,
            action,
            targetType,
            targetId: item._id,
            targetLabel: label(item.content),
            relatedUserId: item.userId,
            ...(changes ? { changes } : {}),
        });
    }
}
