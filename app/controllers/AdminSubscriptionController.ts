import { Request, Response } from 'express';
import { Types } from 'mongoose';
import AdminSubscriptionService, { SUBSCRIPTION_SORTS } from '../services/AdminSubscriptionService';
import AdminUserService from '../services/AdminUserService';
import PaymentEventService, { EVENT_VIEWS, EventView } from '../services/PaymentEventService';
import { sendError } from '../utils/httpError';
import { parseListQuery } from '../utils/listQuery';
import { idParam } from '../utils/validate';

const NO_ACCOUNT = 'This account does not exist.';

/**
 * /api/admin/subscriptions, /api/admin/payment-events and /api/admin/users/:id/subscription/*.
 * Every route sits behind isAuthenticated + requireRole('admin'). Actions on a member's subscription
 * answer with the member's full detail, like the other account actions.
 */
export default class AdminSubscriptionController {
    constructor(
        private readonly subscriptions: AdminSubscriptionService,
        private readonly events: PaymentEventService,
        private readonly users: AdminUserService,
    ) {}

    list = async (req: Request, res: Response) => {
        try {
            const q = parseListQuery(req.query, { sorts: SUBSCRIPTION_SORTS, defaultSort: 'recent' });
            const { state, tier } = req.query as Record<string, string | undefined>;
            res.json({ status: 'success', data: await this.subscriptions.list(q, { state, tier }) });
        } catch (error) {
            sendError(res, error, 'AdminSubscriptionController.list');
        }
    };

    stats = async (_req: Request, res: Response) => {
        try {
            res.json({ status: 'success', data: await this.subscriptions.stats() });
        } catch (error) {
            sendError(res, error, 'AdminSubscriptionController.stats');
        }
    };

    paymentEvents = async (req: Request, res: Response) => {
        try {
            const q = parseListQuery(req.query, { sorts: { newest: { occurredAt: -1 } }, defaultSort: 'newest' });
            const view = (EVENT_VIEWS as readonly string[]).includes(String(req.query.view)) ? (req.query.view as EventView) : 'all';
            const userId = typeof req.query.userId === 'string' && Types.ObjectId.isValid(req.query.userId) ? req.query.userId : undefined;
            res.json({ status: 'success', data: await this.events.list(q, { view, userId }) });
        } catch (error) {
            sendError(res, error, 'AdminSubscriptionController.paymentEvents');
        }
    };

    cancel = async (req: Request, res: Response) => {
        try {
            const id = idParam(req, NO_ACCOUNT);
            await this.subscriptions.cancel(req.user as any, id, req.body);
            res.json({ status: 'success', data: await this.users.getUser(id) });
        } catch (error) {
            sendError(res, error, 'AdminSubscriptionController.cancel');
        }
    };

    resume = async (req: Request, res: Response) => {
        try {
            const id = idParam(req, NO_ACCOUNT);
            await this.subscriptions.resume(req.user as any, id);
            res.json({ status: 'success', data: await this.users.getUser(id) });
        } catch (error) {
            sendError(res, error, 'AdminSubscriptionController.resume');
        }
    };

    freeAccess = async (req: Request, res: Response) => {
        try {
            const id = idParam(req, NO_ACCOUNT);
            await this.subscriptions.giveFreeAccess(req.user as any, id, req.body);
            res.json({ status: 'success', data: await this.users.getUser(id) });
        } catch (error) {
            sendError(res, error, 'AdminSubscriptionController.freeAccess');
        }
    };
}
