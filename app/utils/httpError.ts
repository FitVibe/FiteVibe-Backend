import { Response } from 'express';

/** An error with the HTTP status and machine-readable code the API should answer with. */
export class HttpError extends Error {
    constructor(public readonly status: number, public readonly code: string, message: string) {
        super(message);
    }
}

/** Sends an HttpError as { status: "error", code, message }; anything else is logged and becomes a 500. */
export function sendError(res: Response, error: unknown, context: string): void {
    if (error instanceof HttpError) {
        res.status(error.status).json({ status: 'error', code: error.code, message: error.message });
        return;
    }
    console.error(`[${context}]`, error);
    res.status(500).json({ status: 'error', code: 'internal_error', message: 'Internal server error' });
}
