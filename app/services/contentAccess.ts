import { Types } from 'mongoose';
import { HttpError } from '../utils/httpError';

/** Whoever is signed in and acting on content: an admin, or a coach for their own items. */
export interface ContentActor {
    _id: Types.ObjectId | string;
    account_type?: string;
}

export const isAdmin = (actor: ContentActor) => actor.account_type === 'admin';

/** Admins act on everything; a coach only on what they created. */
export function canEdit(actor: ContentActor, createdBy: unknown): boolean {
    if (isAdmin(actor)) return true;
    const owner = createdBy && typeof createdBy === 'object' && '_id' in (createdBy as object) ? (createdBy as any)._id : createdBy;
    return owner != null && String(owner) === String(actor._id);
}

export function assertCanEdit(actor: ContentActor, createdBy: unknown): void {
    if (!canEdit(actor, createdBy)) {
        throw new HttpError(403, 'not_owner', 'Only the coach who created this, or an admin, can change it.');
    }
}

export interface PersonView {
    _id: string;
    name: string;
    username: string;
    account_type?: string;
    profile_image?: string;
}

/** A populated user reference as a small display object; null when the account no longer exists. */
export function personView(ref: any): PersonView | null {
    if (!ref || typeof ref !== 'object' || !ref.username) return null;
    return {
        _id: String(ref._id),
        name: `${ref.first_name ?? ''} ${ref.last_name ?? ''}`.trim() || ref.username,
        username: ref.username,
        account_type: ref.account_type,
        profile_image: ref.profile_image || undefined,
    };
}

export const PERSON_FIELDS = 'username first_name last_name account_type profile_image';

/** Field-by-field differences for the audit log. Long values are flagged as changed without copying them. */
export function diff(before: Record<string, any>, after: Record<string, any>, fields: string[], short: string[] = []) {
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const field of fields) {
        if (!(field in after)) continue;
        const a = JSON.stringify(before[field] ?? null);
        const b = JSON.stringify(after[field] ?? null);
        if (a === b) continue;
        changes[field] = short.includes(field) ? { from: before[field] ?? null, to: after[field] ?? null } : { from: null, to: null };
    }
    return changes;
}
