import { Types } from 'mongoose';
import AdminUserService from '../services/AdminUserService';
import AuditService from '../services/AuditService';
import { parseListQuery } from '../utils/listQuery';
import { idParam } from '../utils/validate';
import { routeFor } from './route';

const USER_SORTS = {
    newest: { _id: -1 as const },
    oldest: { _id: 1 as const },
    name: { first_name: 1 as const, last_name: 1 as const },
};
const NO_ACCOUNT = 'This account does not exist.';

const route = routeFor('AdminController');

/** /api/admin/* — every route here sits behind isAuthenticated + requireRole('admin'). */
export default class AdminController {
    constructor(private readonly users: AdminUserService, private readonly audit: AuditService) {}

    summary = route('summary', () => this.users.summary());

    listUsers = route('listUsers', (req) => {
        const q = parseListQuery(req.query, { sorts: USER_SORTS, defaultSort: 'newest' });
        const { type, status, tier, approval } = req.query as Record<string, string | undefined>;
        return this.users.listUsers(q, { type, status, tier, approval });
    });

    getUser = route('getUser', (req) => this.users.getUser(idParam(req, NO_ACCOUNT)));
    createUser = route('createUser', (req) => this.users.createUser(req.user as any, req.body), { status: 201 });
    updateUser = route('updateUser', (req) => this.users.updateUser(req.user as any, idParam(req, NO_ACCOUNT), req.body));
    deleteUser = route('deleteUser', (req) => this.users.deleteUser(req.user as any, idParam(req, NO_ACCOUNT)));
    decideCoach = route('decideCoach', (req) => this.users.decideCoach(req.user as any, idParam(req, NO_ACCOUNT), req.body?.decision));

    auditLog = route('auditLog', (req) => {
        const q = parseListQuery(req.query, { sorts: { newest: { createdAt: -1 } }, defaultSort: 'newest' });
        const targetId = typeof req.query.targetId === 'string' && Types.ObjectId.isValid(req.query.targetId) ? req.query.targetId : undefined;
        return this.audit.list(q, { targetId });
    });
}
