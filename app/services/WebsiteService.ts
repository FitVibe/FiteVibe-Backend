import { Types } from 'mongoose';
import ContactMessage, {
    CONTACT_STATUSES,
    ContactMessageEntity,
    ContactStatus,
    SITE_LANGUAGES,
    SiteLanguage,
} from '@/infrastructure/database/models/contactMessageModel';
import NewsletterSubscriber, {
    NewsletterSubscriberEntity,
    SUBSCRIBER_STATUSES,
    SubscriberStatus,
} from '@/infrastructure/database/models/newsletterSubscriberModel';
import Challenge from '@/infrastructure/database/models/challengeModel';
import Meal from '@/infrastructure/database/models/mealModel';
import Workout from '@/infrastructure/database/models/workoutModel';
import Article from '@/infrastructure/database/models/articleModel';
import AuditService from './AuditService';
import { HttpError } from '../utils/httpError';
import { ListQuery, ListResult, SortSpec, listResult, searchFilter } from '../utils/listQuery';
import { FieldErrors, oneOf, text } from '../utils/validate';

type Actor = { _id: Types.ObjectId | string };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const CONTACT_LIMITS = { name: 100, email: 254, subject: 150, message: 5000 } as const;
/** Exports stop here; a list this long belongs in a mailing tool's own import. */
const EXPORT_MAX = 50_000;
const STATS_TTL_MS = 5 * 60_000;

export const MESSAGE_SORTS: Record<string, SortSpec> = {
    newest: { createdAt: -1, _id: -1 },
    oldest: { createdAt: 1, _id: 1 },
};

export const SUBSCRIBER_SORTS: Record<string, SortSpec> = {
    newest: { subscribedAt: -1, _id: -1 },
    oldest: { subscribedAt: 1, _id: 1 },
    email: { email: 1 },
};

/** "open" is the inbox: everything not archived. */
export const MESSAGE_VIEWS = ['open', ...CONTACT_STATUSES, 'all'] as const;
export type MessageView = (typeof MESSAGE_VIEWS)[number];
export const SUBSCRIBER_VIEWS = [...SUBSCRIBER_STATUSES, 'all'] as const;
export type SubscriberView = (typeof SUBSCRIBER_VIEWS)[number];

export interface ContactMessageRow {
    _id: string;
    name: string;
    email: string;
    subject: string;
    message: string;
    language: SiteLanguage;
    status: ContactStatus;
    readAt: Date | null;
    createdAt: Date;
}

export interface SubscriberRow {
    _id: string;
    email: string;
    language: SiteLanguage;
    status: SubscriberStatus;
    subscribedAt: Date;
    unsubscribedAt: Date | null;
}

export interface LandingStats {
    workouts: number;
    meals: number;
    challenges: number;
    articles: number;
}

export interface CsvFile {
    filename: string;
    body: string;
    rows: number;
}

const toMessage = (m: ContactMessageEntity): ContactMessageRow => ({
    _id: String(m._id),
    name: m.name,
    email: m.email,
    subject: m.subject,
    message: m.message,
    language: m.language,
    status: m.status,
    readAt: m.readAt ?? null,
    createdAt: m.createdAt as Date,
});

const toSubscriber = (s: NewsletterSubscriberEntity): SubscriberRow => ({
    _id: String(s._id),
    email: s.email,
    language: s.language,
    status: s.status,
    subscribedAt: s.subscribedAt,
    unsubscribedAt: s.unsubscribedAt ?? null,
});

const language = (value: unknown): SiteLanguage => ((SITE_LANGUAGES as readonly string[]).includes(String(value)) ? (value as SiteLanguage) : 'en');

/** a•••@example.com: enough to recognise an address in the audit log without keeping it. */
export function maskEmail(email: string): string {
    const [local, domain] = email.split('@');
    return `${local.slice(0, 1)}•••@${domain ?? ''}`;
}

/**
 * One CSV cell. Quotes every value, and puts an apostrophe before text a spreadsheet would run as a
 * formula (=, +, -, @), because these values were typed by anyone on the public website.
 */
export function csvCell(value: unknown): string {
    let s = value instanceof Date ? value.toISOString() : String(value ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
}

/** CRLF lines and a byte-order mark, so Excel opens Arabic text correctly. */
export function toCsv(header: string[], rows: unknown[][]): string {
    return '﻿' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/**
 * The public website's two forms (contact, newsletter), the admin inbox and subscriber list behind
 * them, and the live counts the landing page shows.
 */
export default class WebsiteService {
    private statsCache: { at: number; value: LandingStats } | null = null;

    constructor(private readonly audit: AuditService) {}

    /* ── Public ─────────────────────────────────────────────────────── */

    /**
     * Saves a contact form message. `website` is a field people never see; a value there means a
     * bot filled the form, and the message is dropped while the answer stays the same.
     */
    async contact(body: Record<string, unknown>): Promise<void> {
        const e = new FieldErrors();
        const name = text(e, 'name', body.name, { required: true, max: CONTACT_LIMITS.name });
        const email = text(e, 'email', body.email, { required: true, max: CONTACT_LIMITS.email });
        const subject = text(e, 'subject', body.subject, { required: true, max: CONTACT_LIMITS.subject });
        const message = text(e, 'message', body.message, { required: true, max: CONTACT_LIMITS.message });
        if (email && !e.has('email') && !EMAIL.test(email)) e.add('email', 'invalid');
        e.throwIfAny();
        if (typeof body.website === 'string' && body.website.trim() !== '') return;

        await ContactMessage.create({
            name: name!,
            email: email!.toLowerCase(),
            subject: subject!,
            message: message!,
            language: language(body.language),
            status: 'new',
        });
    }

    /**
     * Adds an address to the newsletter list. Signing up again, or after unsubscribing, is fine and
     * answers the same way, so the form never reveals whether an address was already on the list.
     */
    async subscribe(body: Record<string, unknown>): Promise<void> {
        const e = new FieldErrors();
        const email = text(e, 'email', body.email, { required: true, max: CONTACT_LIMITS.email });
        if (email && !e.has('email') && !EMAIL.test(email)) e.add('email', 'invalid');
        e.throwIfAny();
        if (typeof body.website === 'string' && body.website.trim() !== '') return;

        const address = email!.toLowerCase();
        const lang = language(body.language);
        const existing = await NewsletterSubscriber.findOne({ email: address }).select('status').lean();
        if (existing?.status === 'subscribed') {
            await NewsletterSubscriber.updateOne({ _id: existing._id }, { $set: { language: lang } });
            return;
        }
        try {
            await NewsletterSubscriber.updateOne(
                { email: address },
                {
                    $set: { status: 'subscribed', language: lang, subscribedAt: new Date() },
                    $unset: { unsubscribedAt: 1 },
                },
                { upsert: true },
            );
        } catch (error: any) {
            // Two sign-ups for the same address at once: the other one won, and the address is on the list.
            if (error?.code !== 11000) throw error;
        }
    }

    /** Library sizes for the landing page. Cached for a few minutes: the page is public and busy. */
    async landingStats(): Promise<LandingStats> {
        if (this.statsCache && Date.now() - this.statsCache.at < STATS_TTL_MS) return this.statsCache.value;
        const [workouts, meals, challenges, articles] = await Promise.all([
            Workout.countDocuments({}),
            Meal.countDocuments({}),
            Challenge.countDocuments({ isPublished: true }),
            Article.countDocuments({ isPublished: true, archivedAt: null }),
        ]);
        const value = { workouts, meals, challenges, articles };
        this.statsCache = { at: Date.now(), value };
        return value;
    }

    /* ── Admin: messages ─────────────────────────────────────────────── */

    private messageQuery(view: string | undefined, search: string) {
        const and: Record<string, unknown>[] = [];
        const v = (MESSAGE_VIEWS as readonly string[]).includes(String(view)) ? (view as MessageView) : 'open';
        if (v === 'open') and.push({ status: { $ne: 'archived' } });
        else if (v !== 'all') and.push({ status: v });
        const s = searchFilter(search, ['name', 'email', 'subject', 'message']);
        if (s.$and) and.push(...(s.$and as Record<string, unknown>[]));
        return and.length ? { $and: and } : {};
    }

    async listMessages(q: ListQuery, filters: { view?: string }): Promise<ListResult<ContactMessageRow> & { counts: Record<ContactStatus, number> }> {
        const query = this.messageQuery(filters.view, q.search);
        const [rows, total, groups] = await Promise.all([
            ContactMessage.find(query).sort(q.sort).skip(q.skip).limit(q.limit).lean(),
            ContactMessage.countDocuments(query),
            ContactMessage.aggregate<{ _id: ContactStatus; n: number }>([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
        ]);
        const counts = { new: 0, read: 0, archived: 0 } as Record<ContactStatus, number>;
        for (const g of groups) if (g._id in counts) counts[g._id] = g.n;
        return { ...listResult(rows.map(toMessage), total, q), counts };
    }

    async newMessageCount(): Promise<number> {
        return ContactMessage.countDocuments({ status: 'new' });
    }

    /** Marks a message new (unread), read or archived. Not audited: it only sorts the inbox. */
    async setMessageStatus(id: string, body: Record<string, unknown>): Promise<ContactMessageRow> {
        const e = new FieldErrors();
        const status = oneOf(e, 'status', body.status, CONTACT_STATUSES, { required: true });
        e.throwIfAny();
        const set: Record<string, unknown> = { status };
        const unset: Record<string, 1> = {};
        if (status === 'new') unset.readAt = 1;
        const current = await ContactMessage.findById(id).select('readAt').lean();
        if (!current) throw new HttpError(404, 'not_found', 'This message does not exist.');
        if (status !== 'new' && !current.readAt) set.readAt = new Date();
        const updated = await ContactMessage.findByIdAndUpdate(
            id,
            { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
            { new: true },
        ).lean();
        if (!updated) throw new HttpError(404, 'not_found', 'This message does not exist.');
        return toMessage(updated);
    }

    async deleteMessage(actor: Actor, id: string): Promise<void> {
        const message = await ContactMessage.findByIdAndDelete(id).lean();
        if (!message) throw new HttpError(404, 'not_found', 'This message does not exist.');
        await this.audit.record({
            actorId: actor._id,
            action: 'website.message_deleted',
            targetType: 'contact_message',
            targetId: message._id,
            targetLabel: message.subject.slice(0, 80),
        });
    }

    async exportMessages(actor: Actor, filters: { view?: string; search?: string }): Promise<CsvFile> {
        const rows = await ContactMessage.find(this.messageQuery(filters.view, filters.search ?? ''))
            .sort(MESSAGE_SORTS.newest)
            .limit(EXPORT_MAX)
            .lean();
        await this.audit.record({
            actorId: actor._id,
            action: 'website.messages_exported',
            targetType: 'contact_message',
            targetLabel: `${rows.length} messages`,
        });
        return {
            filename: `fitvibe-messages-${today()}.csv`,
            rows: rows.length,
            body: toCsv(
                ['Received', 'Name', 'Email', 'Subject', 'Message', 'Language', 'Status'],
                rows.map((m) => [m.createdAt, m.name, m.email, m.subject, m.message, m.language, m.status]),
            ),
        };
    }

    /* ── Admin: newsletter subscribers ───────────────────────────────── */

    private subscriberQuery(view: string | undefined, search: string) {
        const and: Record<string, unknown>[] = [];
        const v = (SUBSCRIBER_VIEWS as readonly string[]).includes(String(view)) ? (view as SubscriberView) : 'subscribed';
        if (v !== 'all') and.push({ status: v });
        const s = searchFilter(search, ['email']);
        if (s.$and) and.push(...(s.$and as Record<string, unknown>[]));
        return and.length ? { $and: and } : {};
    }

    async listSubscribers(q: ListQuery, filters: { view?: string }): Promise<ListResult<SubscriberRow> & { counts: Record<SubscriberStatus, number> }> {
        const query = this.subscriberQuery(filters.view, q.search);
        const [rows, total, groups] = await Promise.all([
            NewsletterSubscriber.find(query).sort(q.sort).skip(q.skip).limit(q.limit).lean(),
            NewsletterSubscriber.countDocuments(query),
            NewsletterSubscriber.aggregate<{ _id: SubscriberStatus; n: number }>([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
        ]);
        const counts = { subscribed: 0, unsubscribed: 0 } as Record<SubscriberStatus, number>;
        for (const g of groups) if (g._id in counts) counts[g._id] = g.n;
        return { ...listResult(rows.map(toSubscriber), total, q), counts };
    }

    /** For someone who asked to stop getting the newsletter. Only they can sign up again, with the form. */
    async unsubscribe(actor: Actor, id: string): Promise<SubscriberRow> {
        const sub = await NewsletterSubscriber.findById(id).lean();
        if (!sub) throw new HttpError(404, 'not_found', 'This subscriber does not exist.');
        if (sub.status === 'unsubscribed') return toSubscriber(sub);
        const updated = await NewsletterSubscriber.findByIdAndUpdate(
            id,
            { $set: { status: 'unsubscribed', unsubscribedAt: new Date() } },
            { new: true },
        ).lean();
        await this.audit.record({
            actorId: actor._id,
            action: 'website.subscriber_unsubscribed',
            targetType: 'subscriber',
            targetId: sub._id,
            targetLabel: maskEmail(sub.email),
        });
        return toSubscriber(updated!);
    }

    /** Removes the address entirely, for someone who asked to be forgotten. The audit keeps only a masked form. */
    async deleteSubscriber(actor: Actor, id: string): Promise<void> {
        const sub = await NewsletterSubscriber.findByIdAndDelete(id).lean();
        if (!sub) throw new HttpError(404, 'not_found', 'This subscriber does not exist.');
        await this.audit.record({
            actorId: actor._id,
            action: 'website.subscriber_deleted',
            targetType: 'subscriber',
            targetId: sub._id,
            targetLabel: maskEmail(sub.email),
        });
    }

    async exportSubscribers(actor: Actor, filters: { view?: string; search?: string }): Promise<CsvFile> {
        const rows = await NewsletterSubscriber.find(this.subscriberQuery(filters.view, filters.search ?? ''))
            .sort(SUBSCRIBER_SORTS.newest)
            .limit(EXPORT_MAX)
            .lean();
        await this.audit.record({
            actorId: actor._id,
            action: 'website.subscribers_exported',
            targetType: 'subscriber',
            targetLabel: `${rows.length} subscribers`,
        });
        return {
            filename: `fitvibe-subscribers-${today()}.csv`,
            rows: rows.length,
            body: toCsv(
                ['Email', 'Language', 'Status', 'Subscribed', 'Unsubscribed'],
                rows.map((s) => [s.email, s.language, s.status, s.subscribedAt, s.unsubscribedAt ?? '']),
            ),
        };
    }
}

function today(): string {
    return new Date().toISOString().slice(0, 10);
}
