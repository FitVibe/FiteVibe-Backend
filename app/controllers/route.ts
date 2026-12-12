import { Request, Response } from 'express';
import { sendError } from '../utils/httpError';

type Handler = (req: Request, res: Response) => Promise<unknown>;

/**
 * Wraps a handler that returns its data: answers { status: 'success', data }, or the API's error
 * shape. A handler that returns nothing answers { deleted: true }. `status` answers 201 (created)
 * or 202 (accepted, still running) instead of 200; `cache` makes a public answer cacheable for that
 * many seconds. A handler that sends its own answer, such as a file download, is left alone.
 */
export const routeFor =
    (controller: string) =>
    (context: string, fn: Handler, opts: { status?: 201 | 202; cache?: number } = {}) =>
    async (req: Request, res: Response) => {
        try {
            const data = await fn(req, res);
            if (res.headersSent) return;
            if (opts.cache) res.setHeader('Cache-Control', `public, max-age=${opts.cache}`);
            res.status(opts.status ?? 200).json({ status: 'success', data: data ?? { deleted: true } });
        } catch (error) {
            sendError(res, error, `${controller}.${context}`);
        }
    };
