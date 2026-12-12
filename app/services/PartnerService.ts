import { Types } from 'mongoose';
import Partner from '@/infrastructure/database/models/partnerModel';
import AuditService from './AuditService';
import { diff } from './contentAccess';
import { newOrder } from './ordering';
import { HttpError } from '../utils/httpError';
import { FieldErrors, bool, sent, text, url } from '../utils/validate';

type Actor = { _id: Types.ObjectId | string };

export const PARTNER_LIMITS = { name: 60, max: 24 } as const;
const NOT_FOUND = 'This partner does not exist.';

export interface PartnerRow {
    _id: string;
    name: string;
    logo: string;
    url?: string;
    isPublished: boolean;
    order: number;
    createdAt?: Date;
    updatedAt?: Date;
}

export interface PublicPartner {
    name: string;
    logo: string;
    url?: string;
}

const row = (p: any): PartnerRow => ({
    _id: String(p._id),
    name: p.name,
    logo: p.logo,
    url: p.url || undefined,
    isPublished: Boolean(p.isPublished),
    order: p.order ?? 0,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
});

const ORDER = { order: 1 as const, createdAt: 1 as const, _id: 1 as const };

/** Partner logos on the landing page. Admins add them, choose the order, and decide which are shown. */
export default class PartnerService {
    constructor(private readonly audit: AuditService) {}

    async list(): Promise<{ items: PartnerRow[]; published: number }> {
        const items = (await Partner.find({}).sort(ORDER).limit(PARTNER_LIMITS.max).lean()).map(row);
        return { items, published: items.filter((p) => p.isPublished).length };
    }

    private parse(body: any, partial: boolean) {
        const e = new FieldErrors();
        const has = (f: string) => !partial || sent(body, f);
        const out: Record<string, any> = {};
        if (has('name')) out.name = text(e, 'name', body.name, { required: true, max: PARTNER_LIMITS.name });
        if (has('logo')) out.logo = url(e, 'logo', body.logo, { required: true });
        if (has('url')) out.url = url(e, 'url', body.url) ?? '';
        if (has('isPublished')) out.isPublished = bool(e, 'isPublished', body.isPublished) ?? false;
        e.throwIfAny();
        return out;
    }

    async create(actor: Actor, body: any): Promise<PartnerRow> {
        const input = this.parse(body ?? {}, false);
        if ((await Partner.countDocuments({})) >= PARTNER_LIMITS.max) {
            throw new HttpError(409, 'too_many', `Keep at most ${PARTNER_LIMITS.max} partners. Delete old ones first.`);
        }
        const last: any = await Partner.findOne({}).sort({ order: -1 }).select('order').lean();
        if (!input.url) delete input.url;
        const created = await Partner.create({ ...input, order: (last?.order ?? -1) + 1, createdBy: new Types.ObjectId(String(actor._id)) });
        await this.audit.record({
            actorId: actor._id,
            action: 'website.partner_created',
            targetType: 'partner',
            targetId: created._id as Types.ObjectId,
            targetLabel: created.name,
            changes: { isPublished: { from: null, to: created.isPublished } },
        });
        return row(created.toObject());
    }

    async update(actor: Actor, id: string, body: any): Promise<PartnerRow> {
        const current: any = await Partner.findById(id).lean();
        if (!current) throw new HttpError(404, 'not_found', NOT_FOUND);
        const input = this.parse(body ?? {}, true);
        const changes = diff({ ...current, url: current.url || '' }, input, Object.keys(input), ['name', 'url', 'isPublished']);
        if (Object.keys(changes).length === 0) return row(current);

        const set: Record<string, unknown> = { ...input };
        const unset: Record<string, 1> = {};
        if ('url' in set && !set.url) {
            delete set.url;
            unset.url = 1;
        }
        await Partner.updateOne({ _id: current._id }, { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) });
        const action = changes.isPublished ? (input.isPublished ? 'website.partner_published' : 'website.partner_unpublished') : 'website.partner_updated';
        await this.audit.record({ actorId: actor._id, action, targetType: 'partner', targetId: current._id, targetLabel: input.name ?? current.name, changes });
        return row(await Partner.findById(id).lean());
    }

    /** `ids` is every partner, in the order the website should show them. */
    async reorder(actor: Actor, ids: unknown): Promise<{ items: PartnerRow[]; published: number }> {
        const all = await Partner.find({}).select('_id').lean();
        const list = newOrder(all.map((p) => String(p._id)), ids);
        await Partner.bulkWrite(list.map((id, order) => ({ updateOne: { filter: { _id: new Types.ObjectId(id) }, update: { $set: { order } } } })));
        await this.audit.record({ actorId: actor._id, action: 'website.partners_reordered', targetType: 'partner', targetLabel: `${list.length}` });
        return this.list();
    }

    async remove(actor: Actor, id: string): Promise<void> {
        const current: any = await Partner.findById(id).lean();
        if (!current) throw new HttpError(404, 'not_found', NOT_FOUND);
        await Partner.deleteOne({ _id: current._id });
        await this.audit.record({
            actorId: actor._id,
            action: 'website.partner_deleted',
            targetType: 'partner',
            targetId: current._id,
            targetLabel: current.name,
            changes: { isPublished: { from: Boolean(current.isPublished), to: null } },
        });
    }

    async publicList(): Promise<PublicPartner[]> {
        const rows = await Partner.find({ isPublished: true }).sort(ORDER).limit(PARTNER_LIMITS.max).lean();
        return rows.map((p: any) => ({ name: p.name, logo: p.logo, ...(p.url ? { url: p.url } : {}) }));
    }
}
