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
    | 'file.uploaded';

export interface AuditLogEntity {
    _id?: Types.ObjectId;
    actorId: Types.ObjectId;
    action: AuditAction;
    targetType: 'user' | 'file';
    targetId?: Types.ObjectId;
    targetLabel?: string;
    changes?: Record<string, { from: unknown; to: unknown }>;
    createdAt?: Date;
}

const auditLogSchema = new Schema<AuditLogEntity>(
    {
        actorId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
        action: { type: String, required: true },
        targetType: { type: String, required: true, enum: ['user', 'file'] },
        targetId: { type: Schema.Types.ObjectId, required: false },
        targetLabel: { type: String, required: false },
        changes: { type: Schema.Types.Mixed, required: false },
    },
    { timestamps: { createdAt: true, updatedAt: false } },
);

auditLogSchema.index({ targetId: 1, createdAt: -1 });
auditLogSchema.index({ createdAt: -1 });

const AuditLog = model<AuditLogEntity>('AuditLog', auditLogSchema);

export default AuditLog;
