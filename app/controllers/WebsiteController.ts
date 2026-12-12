import { Response } from 'express';
import AdminStatsService from '../services/AdminStatsService';
import ArticleService from '../services/ArticleService';
import TestimonialService from '../services/TestimonialService';
import CoachProfileService from '../services/CoachProfileService';
import PartnerService from '../services/PartnerService';
import WebsiteService, { CsvFile, MESSAGE_SORTS, SUBSCRIBER_SORTS } from '../services/WebsiteService';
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

    contact = route(
        'contact',
        async (req) => {
            await this.website.contact(req.body ?? {});
            return { received: true };
        },
        { status: 201 },
    );

    subscribe = route(
        'subscribe',
        async (req) => {
            await this.website.subscribe(req.body ?? {});
            return { subscribed: true };
        },
        { status: 201 },
    );

    landingStats = route('landingStats', () => this.website.landingStats(), { cache: 300 });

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
    createPartner = route('createPartner', (req) => this.partners.create(req.user as any, req.body), { status: 201 });
    updatePartner = route('updatePartner', (req) => this.partners.update(req.user as any, idParam(req, NO_PARTNER), req.body));
    reorderPartners = route('reorderPartners', (req) => this.partners.reorder(req.user as any, req.body?.ids));
    deletePartner = route('deletePartner', (req) => this.partners.remove(req.user as any, idParam(req, NO_PARTNER)));

    adminTestimonials = route('adminTestimonials', () => this.testimonials.list());
    createTestimonial = route('createTestimonial', (req) => this.testimonials.create(req.user as any, req.body), { status: 201 });
    updateTestimonial = route('updateTestimonial', (req) => this.testimonials.update(req.user as any, idParam(req, NO_TESTIMONIAL), req.body));
    reorderTestimonials = route('reorderTestimonials', (req) => this.testimonials.reorder(req.user as any, req.body?.ids));
    deleteTestimonial = route('deleteTestimonial', (req) => this.testimonials.remove(req.user as any, idParam(req, NO_TESTIMONIAL)));

    overview = route('overview', () => this.stats.overview());

    messages = route('messages', (req) =>
        this.website.listMessages(parseListQuery(req.query, { sorts: MESSAGE_SORTS, defaultSort: 'newest' }), { view: str(req.query.view) }),
    );
    setMessageStatus = route('setMessageStatus', (req) => this.website.setMessageStatus(idParam(req, NO_MESSAGE), req.body ?? {}));
    deleteMessage = route('deleteMessage', (req) => this.website.deleteMessage(req.user as any, idParam(req, NO_MESSAGE)));
    exportMessages = route('exportMessages', async (req, res) =>
        sendCsv(res, await this.website.exportMessages(req.user as any, { view: str(req.query.view), search: str(req.query.search) })),
    );

    subscribers = route('subscribers', (req) =>
        this.website.listSubscribers(parseListQuery(req.query, { sorts: SUBSCRIBER_SORTS, defaultSort: 'newest' }), {
            view: str(req.query.view),
        }),
    );
    unsubscribe = route('unsubscribe', (req) => this.website.unsubscribe(req.user as any, idParam(req, NO_SUBSCRIBER)));
    deleteSubscriber = route('deleteSubscriber', (req) => this.website.deleteSubscriber(req.user as any, idParam(req, NO_SUBSCRIBER)));
    exportSubscribers = route('exportSubscribers', async (req, res) =>
        sendCsv(res, await this.website.exportSubscribers(req.user as any, { view: str(req.query.view), search: str(req.query.search) })),
    );
}
