/** "Five warm-up moves!" → "five-warm-up-moves". Arabic letters are kept; accents and marks are dropped. */
export function slugify(title: string): string {
    return title
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 70)
        .replace(/-+$/, '');
}
