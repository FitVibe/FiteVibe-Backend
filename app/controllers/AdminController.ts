import { Request, Response } from 'express';
import { Types } from 'mongoose';
import AdminUserService from '../services/AdminUserService';
import AuditService from '../services/AuditService';
import { HttpError, sendError } from '../utils/httpError';
import { parseListQuery } from '../utils/listQuery';

const USER_SORTS = {
    newest: { _id: -1 as const },
    oldest: { _id: 1 as const },
    name: { first_name: 1 as const, last_name: 1 as const },
};

/** Ids that are not valid ObjectIds answer 404, like ids that don't exist. */
function idParam(req: Request): string {
    const { id } = req.params;
    if (!Types.ObjectId.isValid(id) || String(new Types.ObjectId(id)) !== id) {
        throw new HttpError(404, 'not_found', 'This account does not exist.');
    }
    return id;
}

/** /api/admin/* — every route here sits behind isAuthenticated + requireRole('admin'). */
export default class AdminController {
    constructor(private readonly users: AdminUserService, private readonly audit: AuditService) {}

    summary = async (_req: Request, res: Response) => {
        try {
            res.json({ status: 'success', data: await this.users.summary() });
        } catch (error) {
            sendError(res, error, 'AdminController.summary');
        }
    };

    listUsers = async (req: Request, res: Response) => {
        try {
            const q = parseListQuery(req.query, { sorts: USER_SORTS, defaultSort: 'newest' });
            const { type, status, tier, approval } = req.query as Record<string, string | undefined>;
            res.json({ status: 'success', data: await this.users.listUsers(q, { type, status, tier, approval }) });
        } catch (error) {
            sendError(res, error, 'AdminController.listUsers');
        }
    };

    getUser = async (req: Request, res: Response) => {
        try {
            res.json({ status: 'success', data: await this.users.getUser(idParam(req)) });
        } catch (error) {
            sendError(res, error, 'AdminController.getUser');
        }
    };

    createUser = async (req: Request, res: Response) => {
        try {
            res.status(201).json({ status: 'success', data: await this.users.createUser(req.user as any, req.body) });
        } catch (error) {
            sendError(res, error, 'AdminController.createUser');
        }
    };

    updateUser = async (req: Request, res: Response) => {
        try {
            res.json({ status: 'success', data: await this.users.updateUser(req.user as any, idParam(req), req.body) });
        } catch (error) {
            sendError(res, error, 'AdminController.updateUser');
        }
    };

    deleteUser = async (req: Request, res: Response) => {
        try {
            await this.users.deleteUser(req.user as any, idParam(req));
            res.json({ status: 'success', data: { deleted: true } });
        } catch (error) {
            sendError(res, error, 'AdminController.deleteUser');
        }
    };

    decideCoach = async (req: Request, res: Response) => {
        try {
            res.json({ status: 'success', data: await this.users.decideCoach(req.user as any, idParam(req), req.body?.decision) });
        } catch (error) {
            sendError(res, error, 'AdminController.decideCoach');
        }
    };

    auditLog = async (req: Request, res: Response) => {
        try {
            const q = parseListQuery(req.query, { sorts: { newest: { createdAt: -1 } }, defaultSort: 'newest' });
            const targetId = typeof req.query.targetId === 'string' && Types.ObjectId.isValid(req.query.targetId) ? req.query.targetId : undefined;
            res.json({ status: 'success', data: await this.audit.list(q, { targetId }) });
        } catch (error) {
            sendError(res, error, 'AdminController.auditLog');
        }
    };
}
