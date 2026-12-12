import { Request, Response } from 'express';
import { sendError } from '../utils/httpError';

type Handler = (req: Request, res: Response) => Promise<unknown>;

/**
 * Wraps a handler that returns its data: answers { status: 'success', data }, or the API's error
 * shape. `cache` makes a public answer cacheable for that many seconds; `created` answers 201.
 */
export const routeFor =
    (controller: string) =>
    (context: string, fn: Handler, opts: { created?: boolean; cache?: number } = {}) =>
    async (req: Request, res: Response) => {
        try {
            const data = await fn(req, res);
            if (opts.cache) res.setHeader('Cache-Control', `public, max-age=${opts.cache}`);
            res.status(opts.created ? 201 : 200).json({ status: 'success', data: data ?? { deleted: true } });
        } catch (error) {
            sendError(res, error, `${controller}.${context}`);
        }
    };
