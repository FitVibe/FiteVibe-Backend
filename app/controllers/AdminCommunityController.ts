import AdminCommunityService, { MODERATION_SORTS, REPORT_VIEWS, ReportView } from '../services/AdminCommunityService';
import { parseListQuery } from '../utils/listQuery';
import { idParam } from '../utils/validate';
import { routeFor } from './route';

const NO_POST = 'This post does not exist.';
const NO_COMMENT = 'This comment does not exist.';
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

const route = routeFor('AdminCommunityController');

/**
 * /api/admin/community: every challenge post and comment, the member report queue, and the
 * moderation actions. Every route sits behind isAuthenticated + requireRole('admin').
 */
export default class AdminCommunityController {
    constructor(private readonly community: AdminCommunityService) {}

    posts = route('posts', (req) =>
        this.community.listPosts(parseListQuery(req.query, { sorts: MODERATION_SORTS, defaultSort: 'newest' }), {
            state: str(req.query.state),
            challengeId: str(req.query.challengeId),
            authorId: str(req.query.authorId),
        }),
    );

    comments = route('comments', (req) =>
        this.community.listComments(parseListQuery(req.query, { sorts: MODERATION_SORTS, defaultSort: 'newest' }), {
            state: str(req.query.state),
            challengeId: str(req.query.challengeId),
            postId: str(req.query.postId),
            authorId: str(req.query.authorId),
        }),
    );

    reports = route('reports', (req) => {
        const q = parseListQuery(req.query, { sorts: { any: {} }, defaultSort: 'any' });
        const view = (REPORT_VIEWS as readonly string[]).includes(String(req.query.view)) ? (req.query.view as ReportView) : 'open';
        return this.community.listReports(q, view);
    });

    challenges = route('challenges', () => this.community.challengesWithPosts());

    getPost = route('getPost', (req) => this.community.getPost(idParam(req, NO_POST)));
    hidePost = route('hidePost', (req) => this.community.hidePost(req.user as any, idParam(req, NO_POST)));
    restorePost = route('restorePost', (req) =>
        this.community.restorePost(req.user as any, idParam(req, NO_POST), { reopenReports: req.body?.reopenReports === true }),
    );
    deletePost = route('deletePost', (req) => this.community.deletePost(req.user as any, idParam(req, NO_POST)));
    dismissPostReports = route('dismissPostReports', (req) => this.community.dismissReports(req.user as any, 'post', idParam(req, NO_POST)));

    hideComment = route('hideComment', (req) => this.community.hideComment(req.user as any, idParam(req, NO_COMMENT)));
    restoreComment = route('restoreComment', (req) =>
        this.community.restoreComment(req.user as any, idParam(req, NO_COMMENT), { reopenReports: req.body?.reopenReports === true }),
    );
    deleteComment = route('deleteComment', (req) => this.community.deleteComment(req.user as any, idParam(req, NO_COMMENT)));
    dismissCommentReports = route('dismissCommentReports', (req) =>
        this.community.dismissReports(req.user as any, 'comment', idParam(req, NO_COMMENT)),
    );
}
