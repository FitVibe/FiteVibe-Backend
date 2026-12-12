import BroadcastService from '../services/BroadcastService';
import ReminderHealthService from '../services/ReminderHealthService';
import { parseListQuery } from '../utils/listQuery';
import { idParam } from '../utils/validate';
import { routeFor } from './route';

const route = routeFor('AdminNotificationController');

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
    audience = route('audience', (req) => this.broadcasts.audience(req.body ?? {}));

    /** 202: the message is saved and goes out in the background. */
    broadcast = route('broadcast', (req) => this.broadcasts.send(req.user as any, req.body ?? {}), { status: 202 });

    history = route('history', (req) =>
        this.broadcasts.list(parseListQuery(req.query, { sorts: { newest: { createdAt: -1 } }, defaultSort: 'newest' })),
    );

    getBroadcast = route('getBroadcast', (req) => this.broadcasts.get(idParam(req, 'This message does not exist.')));

    reminderHealth = route('reminderHealth', () => this.reminders.list());
}
