import { Request, Response } from 'express';
import BroadcastService from '../services/BroadcastService';
import ReminderHealthService from '../services/ReminderHealthService';
import { sendError } from '../utils/httpError';
import { parseListQuery } from '../utils/listQuery';
import { idParam } from '../utils/validate';

/**
 * /api/admin/notifications: messages admins send to members, and the health of the automatic
 * reminders. Every route sits behind isAuthenticated + requireRole('admin').
 */
export default class AdminNotificationController {
    constructor(
        private readonly broadcasts: BroadcastService,
        private readonly reminders: ReminderHealthService,
    ) {}

    /** POST, so the audience travels in the same shape as when sending. */
    audience = async (req: Request, res: Response) => {
        try {
            res.json({ status: 'success', data: await this.broadcasts.audience(req.body ?? {}) });
        } catch (error) {
            sendError(res, error, 'AdminNotificationController.audience');
        }
    };

    broadcast = async (req: Request, res: Response) => {
        try {
            res.status(202).json({ status: 'success', data: await this.broadcasts.send(req.user as any, req.body ?? {}) });
        } catch (error) {
            sendError(res, error, 'AdminNotificationController.broadcast');
        }
    };

    history = async (req: Request, res: Response) => {
        try {
            const q = parseListQuery(req.query, { sorts: { newest: { createdAt: -1 } }, defaultSort: 'newest' });
            res.json({ status: 'success', data: await this.broadcasts.list(q) });
        } catch (error) {
            sendError(res, error, 'AdminNotificationController.history');
        }
    };

    getBroadcast = async (req: Request, res: Response) => {
        try {
            res.json({ status: 'success', data: await this.broadcasts.get(idParam(req, 'This message does not exist.')) });
        } catch (error) {
            sendError(res, error, 'AdminNotificationController.getBroadcast');
        }
    };

    reminderHealth = async (_req: Request, res: Response) => {
        try {
            res.json({ status: 'success', data: await this.reminders.list() });
        } catch (error) {
            sendError(res, error, 'AdminNotificationController.reminderHealth');
        }
    };
}
