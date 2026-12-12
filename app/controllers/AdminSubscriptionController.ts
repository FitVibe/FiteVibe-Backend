import { Types } from 'mongoose';
import AdminSubscriptionService, { SUBSCRIPTION_SORTS } from '../services/AdminSubscriptionService';
import AdminUserService from '../services/AdminUserService';
import PaymentEventService, { EVENT_VIEWS, EventView } from '../services/PaymentEventService';
import { parseListQuery } from '../utils/listQuery';
import { idParam } from '../utils/validate';
import { routeFor } from './route';

const NO_ACCOUNT = 'This account does not exist.';

const route = routeFor('AdminSubscriptionController');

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

    list = route('list', (req) => {
        const q = parseListQuery(req.query, { sorts: SUBSCRIPTION_SORTS, defaultSort: 'recent' });
        const { state, tier } = req.query as Record<string, string | undefined>;
        return this.subscriptions.list(q, { state, tier });
    });

    stats = route('stats', () => this.subscriptions.stats());

    paymentEvents = route('paymentEvents', (req) => {
        const q = parseListQuery(req.query, { sorts: { newest: { occurredAt: -1 } }, defaultSort: 'newest' });
        const view = (EVENT_VIEWS as readonly string[]).includes(String(req.query.view)) ? (req.query.view as EventView) : 'all';
        const userId = typeof req.query.userId === 'string' && Types.ObjectId.isValid(req.query.userId) ? req.query.userId : undefined;
        return this.events.list(q, { view, userId });
    });

    cancel = route('cancel', async (req) => {
        const id = idParam(req, NO_ACCOUNT);
        await this.subscriptions.cancel(req.user as any, id, req.body);
        return this.users.getUser(id);
    });

    resume = route('resume', async (req) => {
        const id = idParam(req, NO_ACCOUNT);
        await this.subscriptions.resume(req.user as any, id);
        return this.users.getUser(id);
    });

    freeAccess = route('freeAccess', async (req) => {
        const id = idParam(req, NO_ACCOUNT);
        await this.subscriptions.giveFreeAccess(req.user as any, id, req.body);
        return this.users.getUser(id);
    });
}
