import { Schema, Types, model } from 'mongoose';

/**
 * A member flagging a challenge post or comment for the admins. One report per member per item:
 * reporting again updates the reason. Reports stay after the admin decides, as the record of why.
 */
export const REPORT_TARGETS = ['post', 'comment'] as const;
export type ReportTarget = (typeof REPORT_TARGETS)[number];

export const REPORT_REASONS = ['spam', 'harassment', 'hate', 'inappropriate', 'other'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

/** open: waiting for an admin. actioned: the item was hidden or deleted. dismissed: an admin kept it. */
export const REPORT_STATUSES = ['open', 'actioned', 'dismissed'] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

export type ReportAction = 'hidden' | 'deleted';

export interface ReportEntity {
    _id?: Types.ObjectId;
    targetType: ReportTarget;
    targetId: Types.ObjectId;
    /** The post itself, or the post a comment belongs to. */
    postId: Types.ObjectId;
    challengeId: Types.ObjectId;
    authorId: Types.ObjectId;
    reporterId: Types.ObjectId;
    reason: ReportReason;
    note?: string;
    /** The reported words as they were, so the record still reads after the item is deleted. */
    excerpt: string;
    status: ReportStatus;
    action?: ReportAction;
    resolvedBy?: Types.ObjectId;
    resolvedAt?: Date;
    createdAt?: Date;
    updatedAt?: Date;
}

const reportSchema = new Schema<ReportEntity>(
    {
        targetType: { type: String, required: true, enum: REPORT_TARGETS },
        targetId: { type: Schema.Types.ObjectId, required: true },
        postId: { type: Schema.Types.ObjectId, ref: 'Post', required: true },
        challengeId: { type: Schema.Types.ObjectId, ref: 'Challenge', required: true },
        authorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        reporterId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        reason: { type: String, required: true, enum: REPORT_REASONS },
        note: { type: String, required: false, maxlength: 500 },
        excerpt: { type: String, required: true },
        status: { type: String, required: true, enum: REPORT_STATUSES, default: 'open' },
        action: { type: String, required: false, enum: ['hidden', 'deleted'] },
        resolvedBy: { type: Schema.Types.ObjectId, ref: 'User', required: false },
        resolvedAt: { type: Date, required: false },
    },
    { timestamps: true },
);

reportSchema.index({ targetType: 1, targetId: 1, reporterId: 1 }, { unique: true });
reportSchema.index({ status: 1, createdAt: -1 });
reportSchema.index({ targetId: 1, status: 1 });
reportSchema.index({ postId: 1 });

const Report = model<ReportEntity>('Report', reportSchema);

export default Report;
