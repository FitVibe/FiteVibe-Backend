import { Types } from "mongoose";
import { Post, Comment, Reaction } from "../models/challengeCommunityModel";
import { ChallengePostEntity, ChallengePostCommentEntity } from "@/domain/entities/ChallengeCommunityEntity";
import { IChallengeCommunityRepository } from "@/domain/repositories/IChallengeCommunityRepository";

export class MongoChallengeCommunityRepository implements IChallengeCommunityRepository {
    async createPost(post: Partial<ChallengePostEntity>): Promise<ChallengePostEntity> {
        const newPost = new Post(post);
        return await newPost.save();
    }

    async getChallengePosts(challengeId: string | Types.ObjectId, skip: number = 0, limit: number = 20): Promise<ChallengePostEntity[]> {
        // Posts an admin hid are left out of the members' feed.
        return await Post.find({ challengeId: new Types.ObjectId(challengeId), hiddenAt: null })
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .populate('userId', 'username first_name last_name profile_image');
    }

    async getPostById(postId: string | Types.ObjectId): Promise<ChallengePostEntity | null> {
        return await Post.findById(postId).populate('userId', 'username first_name last_name profile_image');
    }

    async addComment(comment: Partial<ChallengePostCommentEntity>): Promise<ChallengePostCommentEntity> {
        const newComment = new Comment(comment);
        const saved = await newComment.save();
        await this.incrementCommentsCount(comment.postId!, 1);
        return saved;
    }

    async getPostComments(postId: string | Types.ObjectId): Promise<ChallengePostCommentEntity[]> {
        return await Comment.find({ postId: new Types.ObjectId(postId), hiddenAt: null })
            .sort({ createdAt: 1 })
            .populate('userId', 'username first_name last_name profile_image');
    }

    async toggleReaction(
        postId: string | Types.ObjectId,
        userId: string | Types.ObjectId,
        reactionType: string
    ): Promise<{ reacted: boolean; reactionType?: string }> {
        const pId = new Types.ObjectId(postId);
        const uId = new Types.ObjectId(userId);

        const existing = await Reaction.findOne({ postId: pId, userId: uId });

        if (existing) {
            if (existing.reactionType === reactionType) {
                // Remove reaction if clicking same reaction type
                await Reaction.deleteOne({ _id: existing._id });
                await this.incrementReactionsCount(postId, -1);
                return { reacted: false };
            } else {
                // Change reaction type
                existing.reactionType = reactionType as any;
                await existing.save();
                return { reacted: true, reactionType };
            }
        } else {
            // New reaction
            const newReaction = new Reaction({
                postId: pId,
                userId: uId,
                reactionType,
            });
            await newReaction.save();
            await this.incrementReactionsCount(postId, 1);
            return { reacted: true, reactionType };
        }
    }

    async getUserReaction(postId: string | Types.ObjectId, userId: string | Types.ObjectId): Promise<string | null> {
        const reaction = await Reaction.findOne({
            postId: new Types.ObjectId(postId),
            userId: new Types.ObjectId(userId),
        });
        return reaction ? reaction.reactionType : null;
    }

    /** The reader's reaction on each of these posts, in one query. */
    async getUserReactions(postIds: Array<string | Types.ObjectId>, userId: string | Types.ObjectId): Promise<Map<string, string>> {
        if (postIds.length === 0) return new Map();
        const rows = await Reaction.find({
            postId: { $in: postIds.map((id) => new Types.ObjectId(id)) },
            userId: new Types.ObjectId(userId),
        }).select('postId reactionType').lean();
        return new Map(rows.map((r) => [String(r.postId), r.reactionType]));
    }

    async incrementReactionsCount(postId: string | Types.ObjectId, delta: number): Promise<void> {
        await Post.findByIdAndUpdate(postId, { $inc: { reactionsCount: delta } });
    }

    async incrementCommentsCount(postId: string | Types.ObjectId, delta: number): Promise<void> {
        await Post.findByIdAndUpdate(postId, { $inc: { commentsCount: delta } });
    }
}
