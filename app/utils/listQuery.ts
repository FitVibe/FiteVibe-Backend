/**
 * Shared paging, search and sorting for list endpoints, so every admin table
 * accepts the same query: ?search=&sort=&skip=&limit=
 * and answers { items, total, skip, limit, hasMore }.
 */
export type SortSpec = Record<string, 1 | -1>;

export interface ListQuery {
    skip: number;
    limit: number;
    search: string;
    sort: SortSpec;
}

export interface ListResult<T> {
    items: T[];
    total: number;
    skip: number;
    limit: number;
    hasMore: boolean;
}

export function parseListQuery(
    query: Record<string, unknown>,
    options: { sorts: Record<string, SortSpec>; defaultSort: string; maxLimit?: number },
): ListQuery {
    const maxLimit = options.maxLimit ?? 100;
    const skip = Math.max(0, Number.parseInt(String(query.skip ?? '0'), 10) || 0);
    const limit = Math.min(maxLimit, Math.max(1, Number.parseInt(String(query.limit ?? '20'), 10) || 20));
    const search = typeof query.search === 'string' ? query.search.trim().slice(0, 100) : '';
    const sortKey = typeof query.sort === 'string' && options.sorts[query.sort] ? query.sort : options.defaultSort;
    return { skip, limit, search, sort: options.sorts[sortKey] };
}

export function listResult<T>(items: T[], total: number, q: Pick<ListQuery, 'skip' | 'limit'>): ListResult<T> {
    return { items, total, skip: q.skip, limit: q.limit, hasMore: q.skip + items.length < total };
}

/** Escapes user input for use inside a RegExp, so a search for "a.b" matches literally. */
export function escapeRegex(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Every word of the search must match at least one of the fields, case-insensitively.
 * "david wil" finds first_name "David", last_name "Williams".
 */
export function searchFilter(search: string, fields: string[]): Record<string, unknown> {
    const words = search.split(/\s+/).filter(Boolean).slice(0, 5);
    if (words.length === 0) return {};
    return {
        $and: words.map((word) => ({
            $or: fields.map((field) => ({ [field]: { $regex: escapeRegex(word), $options: 'i' } })),
        })),
    };
}
