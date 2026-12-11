import { NextFunction, Request, Response } from 'express';
import { isIP } from 'net';

/**
 * Where a request came from. Behind the nginx proxy every request arrives from a private
 * address, so the client's address is the X-Real-IP header nginx sets. A request from a public
 * address reached the API directly, and its headers are not trusted.
 */
export function clientAddress(req: Request): string {
    const socket = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
    const forwarded = String(req.headers['x-real-ip'] ?? '').trim();
    if (forwarded && isIP(forwarded) && isPrivate(socket)) return forwarded;
    return socket || 'unknown';
}

function isPrivate(address: string): boolean {
    if (address === '127.0.0.1' || address === '::1') return true;
    if (/^10\./.test(address) || /^192\.168\./.test(address)) return true;
    const m = /^172\.(\d+)\./.exec(address);
    if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
    return /^f[cd][0-9a-f]{2}:/i.test(address);
}

/**
 * Allows `max` requests per address in a sliding `windowMs`, then answers 429 rate_limited.
 * Kept in memory: enough for one API process; counts reset when the server restarts.
 */
export function rateLimit({ max, windowMs, name }: { max: number; windowMs: number; name: string }) {
    const hits = new Map<string, number[]>();

    // Forget addresses that have been quiet for a whole window, so the map stays small.
    const sweep = setInterval(() => {
        const cutoff = Date.now() - windowMs;
        for (const [key, times] of hits) {
            if (times[times.length - 1] <= cutoff) hits.delete(key);
        }
    }, windowMs);
    sweep.unref();

    return (req: Request, res: Response, next: NextFunction) => {
        const key = clientAddress(req);
        const now = Date.now();
        const recent = (hits.get(key) ?? []).filter((t) => t > now - windowMs);
        if (recent.length >= max) {
            const retryAfter = Math.ceil((recent[0] + windowMs - now) / 1000);
            res.setHeader('Retry-After', String(retryAfter));
            res.status(429).json({
                status: 'error',
                code: 'rate_limited',
                message: 'Too many requests from this address. Try again in a few minutes.',
            });
            console.warn(`[rateLimit:${name}] limited a client`);
            return;
        }
        recent.push(now);
        hits.set(key, recent);
        next();
    };
}
