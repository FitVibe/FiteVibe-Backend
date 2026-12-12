import { Types } from 'mongoose';
import Testimonial from '@/infrastructure/database/models/testimonialModel';
import { SITE_LANGUAGES, SiteLanguage } from '@/infrastructure/database/models/contactMessageModel';
import AuditService from './AuditService';
import { diff } from './contentAccess';
import { HttpError } from '../utils/httpError';
import { FieldErrors, bool, oneOf, sent, text, url } from '../utils/validate';

type Actor = { _id: Types.ObjectId | string };

export const TESTIMONIAL_LIMITS = { name: 80, detail: 80, quote: 400, minQuote: 10, max: 100 } as const;
const NOT_FOUND = 'This testimonial does not exist.';

export interface TestimonialRow {
    _id: string;
    name: string;
    detail?: string;
    quote: string;
    language: SiteLanguage;
    avatar?: string;
    consent: boolean;
    isPublished: boolean;
    order: number;
    createdAt?: Date;
    updatedAt?: Date;
}

export interface PublicTestimonial {
    name: string;
    detail?: string;
    quote: string;
    language: SiteLanguage;
    avatar?: string;
}

const row = (t: any): TestimonialRow => ({
    _id: String(t._id),
    name: t.name,
    detail: t.detail || undefined,
    quote: t.quote,
    language: t.language,
    avatar: t.avatar || undefined,
    consent: Boolean(t.consent),
    isPublished: Boolean(t.isPublished),
    order: t.order ?? 0,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
});

const SHOWN = { isPublished: true, consent: true };
const ORDER = { order: 1 as const, createdAt: 1 as const, _id: 1 as const };

/**
 * Members' words on the website. Admins add them, choose the order, and publish them only once the
 * member has agreed; withdrawing that agreement takes the testimonial off the website straight away.
 */
export default class TestimonialService {
    constructor(private readonly audit: AuditService) {}

    async list(): Promise<{ items: TestimonialRow[]; published: number }> {
        const rows = await Testimonial.find({}).sort(ORDER).limit(TESTIMONIAL_LIMITS.max).lean();
        const items = rows.map(row);
        return { items, published: items.filter((t) => t.isPublished && t.consent).length };
    }

    private parse(body: any, partial: boolean) {
        const e = new FieldErrors();
        const has = (f: string) => !partial || sent(body, f);
        const out: Record<string, any> = {};
        if (has('name')) out.name = text(e, 'name', body.name, { required: true, min: 2, max: TESTIMONIAL_LIMITS.name });
        if (has('detail')) out.detail = text(e, 'detail', body.detail, { max: TESTIMONIAL_LIMITS.detail }) ?? '';
        if (has('quote')) out.quote = text(e, 'quote', body.quote, { required: true, min: TESTIMONIAL_LIMITS.minQuote, max: TESTIMONIAL_LIMITS.quote });
        if (has('language')) out.language = oneOf(e, 'language', body.language, SITE_LANGUAGES, { required: true });
        if (has('avatar')) out.avatar = url(e, 'avatar', body.avatar) ?? '';
        if (has('consent')) out.consent = bool(e, 'consent', body.consent) ?? false;
        if (has('isPublished')) out.isPublished = bool(e, 'isPublished', body.isPublished) ?? false;
        e.throwIfAny();
        return out;
    }

    private static checkConsent(next: { consent?: boolean; isPublished?: boolean }) {
        if (next.isPublished && !next.consent) {
            throw new HttpError(400, 'consent_required', 'Publish a testimonial only after the member agreed to share it.', { consent: 'required' });
        }
    }

    async create(actor: Actor, body: any): Promise<TestimonialRow> {
        const input = this.parse(body ?? {}, false);
        TestimonialService.checkConsent(input);
        const count = await Testimonial.countDocuments({});
        if (count >= TESTIMONIAL_LIMITS.max) throw new HttpError(409, 'too_many', `Keep at most ${TESTIMONIAL_LIMITS.max} testimonials. Delete old ones first.`);
        const last: any = await Testimonial.findOne({}).sort({ order: -1 }).select('order').lean();
        for (const field of ['detail', 'avatar']) if (!input[field]) delete input[field];

        const created = await Testimonial.create({ ...input, order: (last?.order ?? -1) + 1, createdBy: new Types.ObjectId(String(actor._id)) });
        await this.audit.record({
            actorId: actor._id,
            action: 'website.testimonial_created',
            targetType: 'testimonial',
            targetId: created._id as Types.ObjectId,
            targetLabel: created.name,
            changes: { isPublished: { from: null, to: created.isPublished } },
        });
        return row(created.toObject());
    }

    async update(actor: Actor, id: string, body: any): Promise<TestimonialRow> {
        const current: any = await Testimonial.findById(id).lean();
        if (!current) throw new HttpError(404, 'not_found', NOT_FOUND);
        const input = this.parse(body ?? {}, true);
        // No agreement, nothing on the website.
        if (input.consent === false) input.isPublished = false;
        TestimonialService.checkConsent({ consent: input.consent ?? current.consent, isPublished: input.isPublished ?? current.isPublished });

        const before = { ...current, detail: current.detail || '', avatar: current.avatar || '' };
        const changes = diff(before, input, Object.keys(input), ['name', 'detail', 'language', 'consent', 'isPublished']);
        if (Object.keys(changes).length === 0) return row(current);

        const set: Record<string, unknown> = { ...input };
        const unset: Record<string, 1> = {};
        for (const field of ['detail', 'avatar']) {
            if (field in set && !set[field]) {
                delete set[field];
                unset[field] = 1;
            }
        }
        await Testimonial.updateOne({ _id: current._id }, { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) });

        const action = changes.isPublished
            ? input.isPublished
                ? 'website.testimonial_published'
                : 'website.testimonial_unpublished'
            : 'website.testimonial_updated';
        await this.audit.record({ actorId: actor._id, action, targetType: 'testimonial', targetId: current._id, targetLabel: input.name ?? current.name, changes });
        return row(await Testimonial.findById(id).lean());
    }

    /** `ids` is every testimonial, in the order the website should show them. */
    async reorder(actor: Actor, ids: unknown): Promise<{ items: TestimonialRow[]; published: number }> {
        const all = await Testimonial.find({}).select('_id').lean();
        const known = new Set(all.map((t) => String(t._id)));
        const list = Array.isArray(ids) ? ids.map(String) : [];
        if (list.length !== known.size || new Set(list).size !== list.length || list.some((id) => !known.has(id))) {
            throw new HttpError(409, 'stale_order', 'The list changed while you were ordering it. Reload and try again.');
        }
        await Testimonial.bulkWrite(list.map((id, order) => ({ updateOne: { filter: { _id: new Types.ObjectId(id) }, update: { $set: { order } } } })));
        await this.audit.record({ actorId: actor._id, action: 'website.testimonials_reordered', targetType: 'testimonial', targetLabel: `${list.length}` });
        return this.list();
    }

    async remove(actor: Actor, id: string): Promise<void> {
        const current: any = await Testimonial.findById(id).lean();
        if (!current) throw new HttpError(404, 'not_found', NOT_FOUND);
        await Testimonial.deleteOne({ _id: current._id });
        await this.audit.record({
            actorId: actor._id,
            action: 'website.testimonial_deleted',
            targetType: 'testimonial',
            targetId: current._id,
            targetLabel: current.name,
            changes: { isPublished: { from: Boolean(current.isPublished), to: null } },
        });
    }

    /** What the website shows: published testimonials the member agreed to, in the chosen order. */
    async publicList(): Promise<PublicTestimonial[]> {
        const rows = await Testimonial.find(SHOWN).sort(ORDER).limit(TESTIMONIAL_LIMITS.max).lean();
        return rows.map((t: any) => ({
            name: t.name,
            ...(t.detail ? { detail: t.detail } : {}),
            quote: t.quote,
            language: t.language,
            ...(t.avatar ? { avatar: t.avatar } : {}),
        }));
    }
}
