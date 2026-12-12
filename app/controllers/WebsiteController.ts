import { Request, Response } from 'express';
import AdminStatsService from '../services/AdminStatsService';
import ArticleService from '../services/ArticleService';
import TestimonialService from '../services/TestimonialService';
import CoachProfileService from '../services/CoachProfileService';
import PartnerService from '../services/PartnerService';
import WebsiteService, { CsvFile, MESSAGE_SORTS, SUBSCRIBER_SORTS } from '../services/WebsiteService';
import { sendError } from '../utils/httpError';
import { parseListQuery } from '../utils/listQuery';
import { idParam } from '../utils/validate';
import { routeFor } from './route';

const NO_MESSAGE = 'This message does not exist.';
const NO_SUBSCRIBER = 'This subscriber does not exist.';
const NO_TESTIMONIAL = 'This testimonial does not exist.';
const NO_COACH = 'This coach profile does not exist.';
const NO_PARTNER = 'This partner does not exist.';
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
/** Public lists are small pages: the landing page asks for a few, the blog for a page at a time. */
const PUBLIC_PAGE = { sorts: { newest: {} }, defaultSort: 'newest', maxLimit: 24 };

const route = routeFor('WebsiteController');

function sendCsv(res: Response, file: CsvFile) {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Row-Count', String(file.rows));
    res.send(file.body);
}

/**
 * The public website's forms (/api/contact, /api/newsletter) and landing counts (/api/site/stats),
 * and, under /api/admin, the analytics and the website inbox. Admin routes sit behind
 * isAuthenticated + requireRole('admin').
 */
export default class WebsiteController {
    constructor(
        private readonly website: WebsiteService,
        private readonly stats: AdminStatsService,
        private readonly articles: ArticleService,
        private readonly testimonials: TestimonialService,
        private readonly coaches: CoachProfileService,
        private readonly partners: PartnerService,
    ) {}

    /* ── Public ─────────────────────────────────────────────────────── */

    contact = async (req: Request, res: Response) => {
        try {
            await this.website.contact(req.body ?? {});
            res.status(201).json({ status: 'success', data: { received: true } });
        } catch (error) {
            sendError(res, error, 'WebsiteController.contact');
        }
    };

    subscribe = async (req: Request, res: Response) => {
        try {
            await this.website.subscribe(req.body ?? {});
            res.status(201).json({ status: 'success', data: { subscribed: true } });
        } catch (error) {
            sendError(res, error, 'WebsiteController.subscribe');
        }
    };

    landingStats = async (_req: Request, res: Response) => {
        try {
            res.setHeader('Cache-Control', 'public, max-age=300');
            res.json({ status: 'success', data: await this.website.landingStats() });
        } catch (error) {
            sendError(res, error, 'WebsiteController.landingStats');
        }
    };

    /** GET /api/site/articles?topic=&language=&prefer=&skip=&limit= */
    articleList = route(
        'articleList',
        (req) =>
            this.articles.publicList(parseListQuery(req.query, PUBLIC_PAGE), {
                topic: str(req.query.topic),
                language: str(req.query.language),
                prefer: str(req.query.prefer),
            }),
        { cache: 60 },
    );

    /** GET /api/site/articles/:slug */
    article = route('article', (req) => this.articles.publicGet(String(req.params.slug ?? '')), { cache: 60 });

    /** GET /api/site/testimonials */
    testimonialList = route('testimonialList', () => this.testimonials.publicList(), { cache: 60 });

    /** GET /api/site/coaches */
    coachList = route('coachList', () => this.coaches.publicList(), { cache: 60 });

    /** GET /api/site/coaches/:slug */
    coach = route('coach', (req) => this.coaches.publicGet(String(req.params.slug ?? '')), { cache: 60 });

    /** GET /api/site/partners */
    partnerList = route('partnerList', () => this.partners.publicList(), { cache: 60 });

    /* ── Admin ──────────────────────────────────────────────────────── */

    adminCoaches = route('adminCoaches', () => this.coaches.adminList());
    setCoachHidden = route('setCoachHidden', (req) => this.coaches.setHidden(req.user as any, idParam(req, NO_COACH), req.body?.hidden));
    reorderCoaches = route('reorderCoaches', (req) => this.coaches.reorder(req.user as any, req.body?.ids));

    adminPartners = route('adminPartners', () => this.partners.list());
    createPartner = route('createPartner', (req) => this.partners.create(req.user as any, req.body), { created: true });
    updatePartner = route('updatePartner', (req) => this.partners.update(req.user as any, idParam(req, NO_PARTNER), req.body));
    reorderPartners = route('reorderPartners', (req) => this.partners.reorder(req.user as any, req.body?.ids));
    deletePartner = route('deletePartner', (req) => this.partners.remove(req.user as any, idParam(req, NO_PARTNER)));

    adminTestimonials = route('adminTestimonials', () => this.testimonials.list());
    createTestimonial = route('createTestimonial', (req) => this.testimonials.create(req.user as any, req.body), { created: true });
    updateTestimonial = route('updateTestimonial', (req) => this.testimonials.update(req.user as any, idParam(req, NO_TESTIMONIAL), req.body));
    reorderTestimonials = route('reorderTestimonials', (req) => this.testimonials.reorder(req.user as any, req.body?.ids));
    deleteTestimonial = route('deleteTestimonial', (req) => this.testimonials.remove(req.user as any, idParam(req, NO_TESTIMONIAL)));

    overview = async (_req: Request, res: Response) => {
        try {
            res.json({ status: 'success', data: await this.stats.overview() });
        } catch (error) {
            sendError(res, error, 'WebsiteController.overview');
        }
    };

    messages = async (req: Request, res: Response) => {
        try {
            const q = parseListQuery(req.query, { sorts: MESSAGE_SORTS, defaultSort: 'newest' });
            res.json({ status: 'success', data: await this.website.listMessages(q, { view: str(req.query.view) }) });
        } catch (error) {
            sendError(res, error, 'WebsiteController.messages');
        }
    };

    setMessageStatus = async (req: Request, res: Response) => {
        try {
            const id = idParam(req, NO_MESSAGE);
            res.json({ status: 'success', data: await this.website.setMessageStatus(id, req.body ?? {}) });
        } catch (error) {
            sendError(res, error, 'WebsiteController.setMessageStatus');
        }
    };

    deleteMessage = async (req: Request, res: Response) => {
        try {
            await this.website.deleteMessage(req.user as any, idParam(req, NO_MESSAGE));
            res.json({ status: 'success', data: { deleted: true } });
        } catch (error) {
            sendError(res, error, 'WebsiteController.deleteMessage');
        }
    };

    exportMessages = async (req: Request, res: Response) => {
        try {
            sendCsv(res, await this.website.exportMessages(req.user as any, { view: str(req.query.view), search: str(req.query.search) }));
        } catch (error) {
            sendError(res, error, 'WebsiteController.exportMessages');
        }
    };

    subscribers = async (req: Request, res: Response) => {
        try {
            const q = parseListQuery(req.query, { sorts: SUBSCRIBER_SORTS, defaultSort: 'newest' });
            res.json({ status: 'success', data: await this.website.listSubscribers(q, { view: str(req.query.view) }) });
        } catch (error) {
            sendError(res, error, 'WebsiteController.subscribers');
        }
    };

    unsubscribe = async (req: Request, res: Response) => {
        try {
            res.json({ status: 'success', data: await this.website.unsubscribe(req.user as any, idParam(req, NO_SUBSCRIBER)) });
        } catch (error) {
            sendError(res, error, 'WebsiteController.unsubscribe');
        }
    };

    deleteSubscriber = async (req: Request, res: Response) => {
        try {
            await this.website.deleteSubscriber(req.user as any, idParam(req, NO_SUBSCRIBER));
            res.json({ status: 'success', data: { deleted: true } });
        } catch (error) {
            sendError(res, error, 'WebsiteController.deleteSubscriber');
        }
    };

    exportSubscribers = async (req: Request, res: Response) => {
        try {
            sendCsv(res, await this.website.exportSubscribers(req.user as any, { view: str(req.query.view), search: str(req.query.search) }));
        } catch (error) {
            sendError(res, error, 'WebsiteController.exportSubscribers');
        }
    };
}
