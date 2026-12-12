import { HttpError } from '../utils/httpError';

/**
 * Checks a new order sent by an admin: it must name every item exactly once. Anything else means
 * the list changed in another tab while they were ordering it.
 */
export function newOrder(known: string[], ids: unknown): string[] {
    const set = new Set(known);
    const list = Array.isArray(ids) ? ids.map(String) : [];
    if (list.length !== set.size || new Set(list).size !== list.length || list.some((id) => !set.has(id))) {
        throw new HttpError(409, 'stale_order', 'The list changed while you were ordering it. Reload and try again.');
    }
    return list;
}
