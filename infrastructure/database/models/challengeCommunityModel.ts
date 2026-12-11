import { Schema, model } from 'mongoose';
import { ChallengePostEntity, ChallengePostCommentEntity, ChallengePostReactionEntity } from '@/domain/entities/ChallengeCommunityEntity';

export const challengePostSchema = new Schema<ChallengePostEntity>({
    challengeId: {
        type: Schema.Types.ObjectId,
        ref: 'Challenge',
        required: true,
        index: true,
    },
    userId: {
        type: Schema.Types.ObjectId,
        ref: 'User',
        required: true,
    },
    content: {
        type: String,
        required: true,
    },
    image: {
        type: String,
        required: false,
    },
    reactionsCount: {
        type: Number,
        required: true,
        default: 0,
    },
    commentsCount: {
        type: Number,
        required: true,
        default: 0,
    },
    // Set when an admin hides it: members stop seeing it, and an admin can restore it.
    hiddenAt: {
        type: Date,
        required: false,
        default: null,
    },
    hiddenBy: {
        type: Schema.Types.ObjectId,
        ref: 'User',
        required: false,
    },
}, { timestamps: true });

export const challengePostCommentSchema = new Schema<ChallengePostCommentEntity>({
    postId: {
        type: Schema.Types.ObjectId,
        ref: 'Post',
        required: true,
        index: true,
    },
    userId: {
        type: Schema.Types.ObjectId,
        ref: 'User',
        required: true,
    },
    content: {
        type: String,
        required: true,
    },
    // Set when an admin hides it: members stop seeing it, and an admin can restore it.
    hiddenAt: {
        type: Date,
        required: false,
        default: null,
    },
    hiddenBy: {
        type: Schema.Types.ObjectId,
        ref: 'User',
        required: false,
    },
}, { timestamps: true });

export const challengePostReactionSchema = new Schema<ChallengePostReactionEntity>({
    postId: {
        type: Schema.Types.ObjectId,
        ref: 'Post',
        required: true,
    },
    userId: {
        type: Schema.Types.ObjectId,
        ref: 'User',
        required: true,
    },
    reactionType: {
        type: String,
        required: true,
        enum: ['like', 'fire', 'clap', 'muscle'],
        default: 'like',
    },
}, { timestamps: true });

challengePostReactionSchema.index({ postId: 1, userId: 1 }, { unique: true });
// Admin moderation lists everything newest first.
challengePostSchema.index({ createdAt: -1 });
challengePostCommentSchema.index({ createdAt: -1 });

export const Post = model<ChallengePostEntity>('Post', challengePostSchema, 'posts');
export const Comment = model<ChallengePostCommentEntity>('Comment', challengePostCommentSchema, 'comments');
export const Reaction = model<ChallengePostReactionEntity>('Reaction', challengePostReactionSchema, 'reactions');
