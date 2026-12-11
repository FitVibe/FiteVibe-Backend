import { Types } from 'mongoose';
import AuditLog, { AuditAction, AuditLogEntity } from '@/infrastructure/database/models/auditLogModel';
import { ListQuery, ListResult, listResult } from '../utils/listQuery';

export interface AuditEntryView {
    _id: string;
    action: AuditAction;
    targetType: AuditLogEntity['targetType'];
    targetId?: string;
    targetLabel?: string;
    relatedUserId?: string;
    changes?: AuditLogEntity['changes'];
    createdAt?: Date;
    actor: { _id: string; name: string } | null;
}

/** Records admin actions and reads them back. Writing never fails the action it describes. */
export default class AuditService {
    async record(entry: Omit<AuditLogEntity, '_id' | 'createdAt' | 'actorId'> & { actorId: string | Types.ObjectId }): Promise<void> {
        try {
            await AuditLog.create({ ...entry, actorId: new Types.ObjectId(String(entry.actorId)) });
        } catch (error) {
            console.error('[AuditService] could not record', entry.action, error);
        }
    }

    async list(q: Pick<ListQuery, 'skip' | 'limit'>, filter: { targetId?: string } = {}): Promise<ListResult<AuditEntryView>> {
        // A member's history also lists actions on their posts and comments.
        const id = filter.targetId ? new Types.ObjectId(filter.targetId) : null;
        const query = id ? { $or: [{ targetId: id }, { relatedUserId: id }] } : {};
        const [rows, total] = await Promise.all([
            AuditLog.find(query)
                .sort({ createdAt: -1 })
                .skip(q.skip)
                .limit(q.limit)
                .populate('actorId', 'username first_name last_name')
                .lean(),
            AuditLog.countDocuments(query),
        ]);
        const items = rows.map((row: any): AuditEntryView => {
            const actor = row.actorId && typeof row.actorId === 'object' && row.actorId.username ? row.actorId : null;
            return {
                _id: String(row._id),
                action: row.action,
                targetType: row.targetType,
                targetId: row.targetId ? String(row.targetId) : undefined,
                targetLabel: row.targetLabel,
                relatedUserId: row.relatedUserId ? String(row.relatedUserId) : undefined,
                changes: row.changes,
                createdAt: row.createdAt,
                actor: actor
                    ? { _id: String(actor._id), name: `${actor.first_name ?? ''} ${actor.last_name ?? ''}`.trim() || actor.username }
                    : null,
            };
        });
        return listResult(items, total, q);
    }
}
