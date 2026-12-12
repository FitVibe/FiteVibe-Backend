import { Schema, Types, model } from 'mongoose';

/**
 * One row per admin action: who did what to which record, and what changed.
 * targetLabel keeps a readable name, so entries stay meaningful after the target is deleted.
 */
export type AuditAction =
    | 'user.created'
    | 'user.updated'
    | 'user.suspended'
    | 'user.reactivated'
    | 'user.role_changed'
    | 'user.coach_assigned'
    | 'user.deleted'
    | 'coach.approved'
    | 'coach.rejected'
    | 'file.uploaded'
    | 'challenge.created'
    | 'challenge.updated'
    | 'challenge.published'
    | 'challenge.unpublished'
    | 'challenge.archived'
    | 'challenge.restored'
    | 'challenge.deleted'
    | 'workout.created'
    | 'workout.updated'
    | 'workout.deleted'
    | 'meal.created'
    | 'meal.updated'
    | 'meal.deleted'
    | 'training_plan.created'
    | 'training_plan.updated'
    | 'training_plan.deleted'
    | 'meal_plan.created'
    | 'meal_plan.updated'
    | 'meal_plan.deleted'
    | 'subscription.canceled'
    | 'subscription.cancel_scheduled'
    | 'subscription.resumed'
    | 'subscription.free_access_given'
    | 'subscription.free_access_changed'
    | 'subscription.free_access_ended'
    | 'community.post_hidden'
    | 'community.post_restored'
    | 'community.post_deleted'
    | 'community.comment_hidden'
    | 'community.comment_restored'
    | 'community.comment_deleted'
    | 'community.reports_dismissed'
    | 'notification.broadcast_sent'
    | 'website.message_deleted'
    | 'website.messages_exported'
    | 'website.subscriber_unsubscribed'
    | 'website.subscriber_deleted'
    | 'website.subscribers_exported'
    | 'article.created'
    | 'article.updated'
    | 'article.published'
    | 'article.unpublished'
    | 'article.archived'
    | 'article.restored'
    | 'article.deleted'
    | 'website.testimonial_created'
    | 'website.testimonial_updated'
    | 'website.testimonial_published'
    | 'website.testimonial_unpublished'
    | 'website.testimonial_deleted'
    | 'website.testimonials_reordered'
    | 'coach_profile.updated'
    | 'coach_profile.published'
    | 'coach_profile.unpublished'
    | 'website.coach_hidden'
    | 'website.coach_shown'
    | 'website.coaches_reordered'
    | 'website.partner_created'
    | 'website.partner_updated'
    | 'website.partner_published'
    | 'website.partner_unpublished'
    | 'website.partner_deleted'
    | 'website.partners_reordered';

export const AUDIT_TARGETS = ['user', 'file', 'challenge', 'workout', 'meal', 'training_plan', 'meal_plan', 'post', 'comment', 'broadcast', 'contact_message', 'subscriber', 'article', 'testimonial', 'coach_profile', 'partner'] as const;
export type AuditTarget = (typeof AUDIT_TARGETS)[number];

export interface AuditLogEntity {
    _id?: Types.ObjectId;
    actorId: Types.ObjectId;
    action: AuditAction;
    targetType: AuditTarget;
    targetId?: Types.ObjectId;
    targetLabel?: string;
    /** The member an action concerns when the target is something of theirs (a post or comment), so it shows in their history. */
    relatedUserId?: Types.ObjectId;
    changes?: Record<string, { from: unknown; to: unknown }>;
    createdAt?: Date;
}

const auditLogSchema = new Schema<AuditLogEntity>(
    {
        actorId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
        action: { type: String, required: true },
        targetType: { type: String, required: true, enum: AUDIT_TARGETS },
        targetId: { type: Schema.Types.ObjectId, required: false },
        targetLabel: { type: String, required: false },
        relatedUserId: { type: Schema.Types.ObjectId, required: false },
        changes: { type: Schema.Types.Mixed, required: false },
    },
    { timestamps: { createdAt: true, updatedAt: false } },
);

auditLogSchema.index({ targetId: 1, createdAt: -1 });
auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ relatedUserId: 1, createdAt: -1 }, { sparse: true });

const AuditLog = model<AuditLogEntity>('AuditLog', auditLogSchema);

export default AuditLog;
