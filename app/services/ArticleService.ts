import { PipelineStage, Types } from 'mongoose';
import Article, { ARTICLE_TOPICS, ArticleTopic } from '@/infrastructure/database/models/articleModel';
import { SITE_LANGUAGES, SiteLanguage } from '@/infrastructure/database/models/contactMessageModel';
import AuditService, { AuditEntryView } from './AuditService';
import { ContentActor, PERSON_FIELDS, PersonView, assertCanEdit, canEdit, diff, isAdmin, personView } from './contentAccess';
import { HttpError } from '../utils/httpError';
import { ListQuery, ListResult, listResult, searchFilter } from '../utils/listQuery';
import { FieldErrors, oneOf, sent, text, url } from '../utils/validate';
import { slugify } from '../utils/slug';
import { publicCoachSlugs } from './CoachProfileService';

export type ArticleStatus = 'draft' | 'published' | 'archived';
/** What an article still needs before it can be on the website. */
export type ArticleBlocker = 'excerpt' | 'body' | 'coverImage';

export const ARTICLE_LIMITS = { title: 140, excerpt: 300, body: 30_000, minBody: 300 } as const;
const WORDS_PER_MINUTE = 200;
const NOT_FOUND = 'This article does not exist.';

export interface ArticleListItem {
    _id: string;
    title: string;
    slug: string;
    excerpt?: string;
    coverImage?: string;
    topic: ArticleTopic;
    language: SiteLanguage;
    status: ArticleStatus;
    readingMinutes: number;
    publishedAt?: Date;
    createdBy: PersonView | null;
    createdAt?: Date;
    updatedAt?: Date;
}

export interface ArticleDetail extends ArticleListItem {
    body: string;
    archivedAt?: Date;
    publishBlockers: ArticleBlocker[];
    canEdit: boolean;
    history: AuditEntryView[];
}

/**
 * Who wrote it, as the website shows it: a coach by name, admins as the FitVibe team.
 * `slug` is the coach's page on the website, when their profile is on it.
 */
export type ArticleAuthor = { role: 'coach'; name: string; photo?: string; slug?: string } | { role: 'team' };

export interface PublicArticleCard {
    slug: string;
    title: string;
    excerpt: string;
    coverImage: string;
    topic: ArticleTopic;
    language: SiteLanguage;
    readingMinutes: number;
    publishedAt: Date;
    author: ArticleAuthor;
}

export interface PublicArticle extends PublicArticleCard {
    body: string;
    related: PublicArticleCard[];
}

export type PublicArticleList = ListResult<PublicArticleCard> & { topics: Record<ArticleTopic, number> };

const statusOf = (a: any): ArticleStatus => (a.archivedAt ? 'archived' : a.isPublished ? 'published' : 'draft');

const STATUS_QUERY: Record<string, Record<string, unknown>> = {
    active: { archivedAt: null },
    draft: { isPublished: false, archivedAt: null },
    published: { isPublished: true, archivedAt: null },
    archived: { archivedAt: { $ne: null } },
};

const LIVE = { isPublished: true, archivedAt: null };
/** Fields that can be left empty while the article is a draft. */
const OPTIONAL = ['excerpt', 'body', 'coverImage'] as const;

export function readingMinutes(body?: string): number {
    const words = (body ?? '').split(/\s+/).filter(Boolean).length;
    return Math.max(1, Math.ceil(words / WORDS_PER_MINUTE));
}

/** The id's last characters keep two articles with the same title apart. */
const slugFor = (title: string, id: Types.ObjectId, long = false) => `${slugify(title) || 'article'}-${long ? String(id) : String(id).slice(-6)}`;

function blockers(a: { excerpt?: string; body?: string; coverImage?: string }): ArticleBlocker[] {
    const out: ArticleBlocker[] = [];
    if (!a.excerpt?.trim()) out.push('excerpt');
    if ((a.body?.trim().length ?? 0) < ARTICLE_LIMITS.minBody) out.push('body');
    if (!a.coverImage) out.push('coverImage');
    return out;
}

function incomplete(a: { body?: string }, missing: ArticleBlocker[], published: boolean) {
    const fields = Object.fromEntries(missing.map((m) => [m, m === 'body' && a.body?.trim() ? 'too_short' : 'required']));
    return new HttpError(
        400,
        'incomplete',
        published
            ? 'A published article needs a summary, a cover image and a full text. Unpublish it first to remove them.'
            : 'This article needs a summary, a cover image and a full text before it can be published.',
        fields,
    );
}

function listItem(a: any): ArticleListItem {
    return {
        _id: String(a._id),
        title: a.title,
        slug: a.slug,
        excerpt: a.excerpt || undefined,
        coverImage: a.coverImage || undefined,
        topic: a.topic,
        language: a.language,
        status: statusOf(a),
        readingMinutes: a.readingMinutes ?? 1,
        publishedAt: a.publishedAt ?? undefined,
        createdBy: personView(a.createdBy),
        createdAt: a.createdAt,
        updatedAt: a.updatedAt,
    };
}

/** Coach pages on the website, by user id. */
type CoachPages = Map<string, string>;

function author(ref: any, pages: CoachPages): ArticleAuthor {
    const person = personView(ref);
    if (!person || person.account_type !== 'coach') return { role: 'team' };
    const slug = pages.get(person._id);
    return { role: 'coach', name: person.name, ...(person.profile_image ? { photo: person.profile_image } : {}), ...(slug ? { slug } : {}) };
}

/** Looks up the website pages of the coaches who wrote these articles. */
const coachPages = (rows: any[]): Promise<CoachPages> =>
    publicCoachSlugs(rows.filter((a) => a.createdBy?.account_type === 'coach').map((a) => String(a.createdBy._id)));

function card(a: any, pages: CoachPages): PublicArticleCard {
    return {
        slug: a.slug,
        title: a.title,
        excerpt: a.excerpt ?? '',
        coverImage: a.coverImage ?? '',
        topic: a.topic,
        language: a.language,
        readingMinutes: a.readingMinutes ?? 1,
        publishedAt: a.publishedAt ?? a.updatedAt,
        author: author(a.createdBy, pages),
    };
}

const topicOf = (value?: string) => (ARTICLE_TOPICS.includes(value as ArticleTopic) ? (value as ArticleTopic) : undefined);
const languageOf = (value?: string) => (SITE_LANGUAGES.includes(value as SiteLanguage) ? (value as SiteLanguage) : undefined);

/**
 * Articles for the website's blog. In the workspace a coach sees and changes only their own;
 * admins see and change everyone's. The public side only ever reads published articles.
 */
export default class ArticleService {
    constructor(private readonly audit: AuditService) {}

    /* ── Workspace ──────────────────────────────────────────────────── */

    private scope(actor: ContentActor, owner?: string): Record<string, unknown> {
        if (!isAdmin(actor) || owner === 'mine') return { createdBy: new Types.ObjectId(String(actor._id)) };
        return {};
    }

    private async load(actor: ContentActor, id: string): Promise<any> {
        const article = await Article.findOne({ _id: id, ...this.scope(actor) }).lean();
        if (!article) throw new HttpError(404, 'not_found', NOT_FOUND);
        return article;
    }

    async list(
        actor: ContentActor,
        q: ListQuery,
        filters: { status?: string; topic?: string; language?: string; owner?: string },
    ): Promise<ListResult<ArticleListItem> & { statusCounts: Record<ArticleStatus, number> }> {
        const base = this.scope(actor, filters.owner);
        const status = filters.status && STATUS_QUERY[filters.status] ? filters.status : 'active';
        const topic = topicOf(filters.topic);
        const language = languageOf(filters.language);
        const query: Record<string, unknown> = {
            ...base,
            ...STATUS_QUERY[status],
            ...searchFilter(q.search, ['title', 'excerpt']),
            ...(topic ? { topic } : {}),
            ...(language ? { language } : {}),
        };

        const [rows, total, draft, published, archived] = await Promise.all([
            Article.find(query, { body: 0 }).sort({ ...q.sort, _id: -1 }).skip(q.skip).limit(q.limit).populate('createdBy', PERSON_FIELDS).lean(),
            Article.countDocuments(query),
            Article.countDocuments({ ...base, ...STATUS_QUERY.draft }),
            Article.countDocuments({ ...base, ...STATUS_QUERY.published }),
            Article.countDocuments({ ...base, ...STATUS_QUERY.archived }),
        ]);
        return { ...listResult(rows.map(listItem), total, q), statusCounts: { draft, published, archived } };
    }

    async get(actor: ContentActor, id: string): Promise<ArticleDetail> {
        const a: any = await Article.findOne({ _id: id, ...this.scope(actor) }).populate('createdBy', PERSON_FIELDS).lean();
        if (!a) throw new HttpError(404, 'not_found', NOT_FOUND);
        const history = await this.audit.list({ skip: 0, limit: 20 }, { targetId: id });
        return {
            ...listItem(a),
            body: a.body ?? '',
            archivedAt: a.archivedAt ?? undefined,
            publishBlockers: blockers(a),
            canEdit: canEdit(actor, a.createdBy),
            history: history.items,
        };
    }

    private parse(body: any, partial: boolean) {
        const e = new FieldErrors();
        const has = (f: string) => !partial || sent(body, f);
        const out: Record<string, any> = {};
        if (has('title')) out.title = text(e, 'title', body.title, { required: true, min: 3, max: ARTICLE_LIMITS.title });
        if (has('topic')) out.topic = oneOf(e, 'topic', body.topic, ARTICLE_TOPICS, { required: true });
        if (has('language')) out.language = oneOf(e, 'language', body.language, SITE_LANGUAGES, { required: true });
        if (has('excerpt')) out.excerpt = text(e, 'excerpt', body.excerpt, { max: ARTICLE_LIMITS.excerpt }) ?? '';
        if (has('body')) out.body = text(e, 'body', body.body, { max: ARTICLE_LIMITS.body }) ?? '';
        if (has('coverImage')) out.coverImage = url(e, 'coverImage', body.coverImage) ?? '';
        e.throwIfAny();
        if ('body' in out) out.readingMinutes = readingMinutes(out.body);
        return out;
    }

    async create(actor: ContentActor, body: any): Promise<ArticleDetail> {
        const input = this.parse(body ?? {}, false);
        for (const field of OPTIONAL) if (!input[field]) delete input[field];
        const _id = new Types.ObjectId();
        const doc = {
            _id,
            ...input,
            readingMinutes: input.readingMinutes ?? 1,
            isPublished: false,
            createdBy: new Types.ObjectId(String(actor._id)),
        };
        try {
            await Article.create({ ...doc, slug: slugFor(input.title, _id) });
        } catch (error: any) {
            if (error?.code !== 11000) throw error;
            await Article.create({ ...doc, slug: slugFor(input.title, _id, true) });
        }
        await this.audit.record({ actorId: actor._id, action: 'article.created', targetType: 'article', targetId: _id, targetLabel: input.title });
        return this.get(actor, String(_id));
    }

    async update(actor: ContentActor, id: string, body: any): Promise<ArticleDetail> {
        const current = await this.load(actor, id);
        assertCanEdit(actor, current.createdBy);
        const input = this.parse(body ?? {}, true);

        if (current.isPublished && !current.archivedAt) {
            const next = { ...current, ...input };
            const missing = blockers(next);
            if (missing.length) throw incomplete(next, missing, true);
        }

        // A field that was never filled and is sent empty has not changed.
        const before = { ...current, ...Object.fromEntries(OPTIONAL.map((f) => [f, current[f] || ''])) };
        const changes = diff(before, input, Object.keys(input).filter((k) => k !== 'readingMinutes'), ['title', 'topic', 'language']);
        if (Object.keys(changes).length) {
            const set: Record<string, unknown> = { ...input };
            // Until it has been on the website, the address follows the title.
            if (input.title && input.title !== current.title && !current.publishedAt) set.slug = slugFor(input.title, current._id);
            const unset: Record<string, 1> = {};
            for (const field of OPTIONAL) {
                if (field in set && !set[field]) {
                    delete set[field];
                    unset[field] = 1;
                }
            }
            await Article.updateOne({ _id: current._id }, { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) });
            await this.audit.record({
                actorId: actor._id,
                action: 'article.updated',
                targetType: 'article',
                targetId: current._id,
                targetLabel: input.title ?? current.title,
                changes,
            });
        }
        return this.get(actor, id);
    }

    /** draft ⇄ published, anything → archived, archived → draft (restore). */
    async setStatus(actor: ContentActor, id: string, next: unknown): Promise<ArticleDetail> {
        const e = new FieldErrors();
        const status = oneOf(e, 'status', next, ['draft', 'published', 'archived'] as const, { required: true });
        e.throwIfAny();

        const a = await this.load(actor, id);
        assertCanEdit(actor, a.createdBy);
        const from = statusOf(a);
        if (from === status) return this.get(actor, id);

        let action: 'article.published' | 'article.unpublished' | 'article.archived' | 'article.restored';
        if (status === 'published') {
            if (from === 'archived') throw new HttpError(409, 'archived', 'Restore this article before publishing it.');
            const missing = blockers(a);
            if (missing.length) throw incomplete(a, missing, false);
            await Article.updateOne({ _id: a._id }, { $set: { isPublished: true, ...(a.publishedAt ? {} : { publishedAt: new Date() }) } });
            action = 'article.published';
        } else if (status === 'archived') {
            await Article.updateOne({ _id: a._id }, { $set: { isPublished: false, archivedAt: new Date() } });
            action = 'article.archived';
        } else if (from === 'archived') {
            await Article.updateOne({ _id: a._id }, { $unset: { archivedAt: 1 }, $set: { isPublished: false } });
            action = 'article.restored';
        } else {
            await Article.updateOne({ _id: a._id }, { $set: { isPublished: false } });
            action = 'article.unpublished';
        }

        await this.audit.record({
            actorId: actor._id,
            action,
            targetType: 'article',
            targetId: a._id,
            targetLabel: a.title,
            changes: { status: { from, to: status } },
        });
        return this.get(actor, id);
    }

    async remove(actor: ContentActor, id: string): Promise<void> {
        const a = await this.load(actor, id);
        assertCanEdit(actor, a.createdBy);
        await Article.deleteOne({ _id: a._id });
        await this.audit.record({
            actorId: actor._id,
            action: 'article.deleted',
            targetType: 'article',
            targetId: a._id,
            targetLabel: a.title,
            changes: { status: { from: statusOf(a), to: null } },
        });
    }

    /* ── Website ────────────────────────────────────────────────────── */

    /** How many articles are on the website now. */
    countPublished(): Promise<number> {
        return Article.countDocuments(LIVE);
    }

    /**
     * Published articles, newest first. With `prefer`, articles in that language come first,
     * so a visitor reading the site in Arabic sees Arabic articles before English ones.
     */
    async publicList(q: Pick<ListQuery, 'skip' | 'limit'>, f: { topic?: string; language?: string; prefer?: string }): Promise<PublicArticleList> {
        const topic = topicOf(f.topic);
        const language = languageOf(f.language);
        const prefer = languageOf(f.prefer);
        const scope: Record<string, unknown> = { ...LIVE, ...(language ? { language } : {}) };
        const match = { ...scope, ...(topic ? { topic } : {}) };

        const pipeline: PipelineStage[] = [
            { $match: match },
            { $addFields: { _later: prefer ? { $cond: [{ $eq: ['$language', prefer] }, 0, 1] } : 0 } },
            { $sort: { _later: 1, publishedAt: -1, _id: -1 } },
            { $skip: q.skip },
            { $limit: q.limit },
            { $project: { body: 0, _later: 0 } },
        ];
        const [rows, total, byTopic] = await Promise.all([
            Article.aggregate(pipeline),
            Article.countDocuments(match),
            Article.aggregate([{ $match: scope }, { $group: { _id: '$topic', n: { $sum: 1 } } }]),
        ]);
        await Article.populate(rows, { path: 'createdBy', select: PERSON_FIELDS });
        const pages = await coachPages(rows);
        const topics = Object.fromEntries(ARTICLE_TOPICS.map((t) => [t, 0])) as Record<ArticleTopic, number>;
        for (const row of byTopic) if (row._id in topics) topics[row._id as ArticleTopic] = row.n;
        return { ...listResult(rows.map((a) => card(a, pages)), total, q), topics };
    }

    /** A coach's published articles, newest first, for their page on the website. */
    async publicByAuthor(userId: Types.ObjectId | string, limit = 6): Promise<PublicArticleCard[]> {
        const rows = await Article.find({ ...LIVE, createdBy: userId })
            .select('-body')
            .sort({ publishedAt: -1, _id: -1 })
            .limit(limit)
            .populate('createdBy', PERSON_FIELDS)
            .lean();
        const pages = await coachPages(rows);
        return rows.map((a) => card(a, pages));
    }

    /** One published article and up to three more on the same topic. */
    async publicGet(slug: string): Promise<PublicArticle> {
        const a: any = await Article.findOne({ slug: String(slug).slice(0, 200), ...LIVE }).populate('createdBy', PERSON_FIELDS).lean();
        if (!a) throw new HttpError(404, 'not_found', NOT_FOUND);
        const [more, pages] = await Promise.all([this.publicList({ skip: 0, limit: 4 }, { topic: a.topic, prefer: a.language }), coachPages([a])]);
        return {
            ...card(a, pages),
            body: a.body ?? '',
            related: more.items.filter((item) => item.slug !== a.slug).slice(0, 3),
        };
    }
}
