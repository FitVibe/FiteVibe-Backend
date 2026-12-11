import { Request, Response } from 'express';
import AdminCommunityService, { MODERATION_SORTS, REPORT_VIEWS, ReportView } from '../services/AdminCommunityService';
import { sendError } from '../utils/httpError';
import { parseListQuery } from '../utils/listQuery';
import { idParam } from '../utils/validate';

const NO_POST = 'This post does not exist.';
const NO_COMMENT = 'This comment does not exist.';
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

/**
 * /api/admin/community: every challenge post and comment, the member report queue, and the
 * moderation actions. Every route sits behind isAuthenticated + requireRole('admin').
 */
export default class AdminCommunityController {
    constructor(private readonly community: AdminCommunityService) {}

    posts = async (req: Request, res: Response) => {
        try {
            const q = parseListQuery(req.query, { sorts: MODERATION_SORTS, defaultSort: 'newest' });
            const data = await this.community.listPosts(q, {
                state: str(req.query.state),
                challengeId: str(req.query.challengeId),
                authorId: str(req.query.authorId),
            });
            res.json({ status: 'success', data });
        } catch (error) {
            sendError(res, error, 'AdminCommunityController.posts');
        }
    };

    comments = async (req: Request, res: Response) => {
        try {
            const q = parseListQuery(req.query, { sorts: MODERATION_SORTS, defaultSort: 'newest' });
            const data = await this.community.listComments(q, {
                state: str(req.query.state),
                challengeId: str(req.query.challengeId),
                postId: str(req.query.postId),
                authorId: str(req.query.authorId),
            });
            res.json({ status: 'success', data });
        } catch (error) {
            sendError(res, error, 'AdminCommunityController.comments');
        }
    };

    reports = async (req: Request, res: Response) => {
        try {
            const q = parseListQuery(req.query, { sorts: { any: {} }, defaultSort: 'any' });
            const view = (REPORT_VIEWS as readonly string[]).includes(String(req.query.view)) ? (req.query.view as ReportView) : 'open';
            res.json({ status: 'success', data: await this.community.listReports(q, view) });
        } catch (error) {
            sendError(res, error, 'AdminCommunityController.reports');
        }
    };

    challenges = async (_req: Request, res: Response) => {
        try {
            res.json({ status: 'success', data: await this.community.challengesWithPosts() });
        } catch (error) {
            sendError(res, error, 'AdminCommunityController.challenges');
        }
    };

    getPost = async (req: Request, res: Response) => {
        try {
            res.json({ status: 'success', data: await this.community.getPost(idParam(req, NO_POST)) });
        } catch (error) {
            sendError(res, error, 'AdminCommunityController.getPost');
        }
    };

    hidePost = async (req: Request, res: Response) => {
        try {
            res.json({ status: 'success', data: await this.community.hidePost(req.user as any, idParam(req, NO_POST)) });
        } catch (error) {
            sendError(res, error, 'AdminCommunityController.hidePost');
        }
    };

    restorePost = async (req: Request, res: Response) => {
        try {
            const reopenReports = req.body?.reopenReports === true;
            res.json({ status: 'success', data: await this.community.restorePost(req.user as any, idParam(req, NO_POST), { reopenReports }) });
        } catch (error) {
            sendError(res, error, 'AdminCommunityController.restorePost');
        }
    };

    deletePost = async (req: Request, res: Response) => {
        try {
            await this.community.deletePost(req.user as any, idParam(req, NO_POST));
            res.json({ status: 'success', data: { deleted: true } });
        } catch (error) {
            sendError(res, error, 'AdminCommunityController.deletePost');
        }
    };

    dismissPostReports = async (req: Request, res: Response) => {
        try {
            res.json({ status: 'success', data: await this.community.dismissReports(req.user as any, 'post', idParam(req, NO_POST)) });
        } catch (error) {
            sendError(res, error, 'AdminCommunityController.dismissPostReports');
        }
    };

    hideComment = async (req: Request, res: Response) => {
        try {
            res.json({ status: 'success', data: await this.community.hideComment(req.user as any, idParam(req, NO_COMMENT)) });
        } catch (error) {
            sendError(res, error, 'AdminCommunityController.hideComment');
        }
    };

    restoreComment = async (req: Request, res: Response) => {
        try {
            const reopenReports = req.body?.reopenReports === true;
            res.json({ status: 'success', data: await this.community.restoreComment(req.user as any, idParam(req, NO_COMMENT), { reopenReports }) });
        } catch (error) {
            sendError(res, error, 'AdminCommunityController.restoreComment');
        }
    };

    deleteComment = async (req: Request, res: Response) => {
        try {
            await this.community.deleteComment(req.user as any, idParam(req, NO_COMMENT));
            res.json({ status: 'success', data: { deleted: true } });
        } catch (error) {
            sendError(res, error, 'AdminCommunityController.deleteComment');
        }
    };

    dismissCommentReports = async (req: Request, res: Response) => {
        try {
            res.json({ status: 'success', data: await this.community.dismissReports(req.user as any, 'comment', idParam(req, NO_COMMENT)) });
        } catch (error) {
            sendError(res, error, 'AdminCommunityController.dismissCommentReports');
        }
    };
}
