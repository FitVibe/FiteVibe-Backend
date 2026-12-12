import { Types } from 'mongoose';
import CoachProfile, {
    Bilingual,
    COACH_SOCIALS,
    COACH_SPECIALITIES,
    CoachSocial,
    CoachSpeciality,
} from '@/infrastructure/database/models/coachProfileModel';
import Challenge from '@/infrastructure/database/models/challengeModel';
import User from '@/infrastructure/database/models/userModel';
import { SITE_LANGUAGES, SiteLanguage } from '@/infrastructure/database/models/contactMessageModel';
import AuditService from './AuditService';
import type ArticleService from './ArticleService';
import type { PublicArticleCard } from './ArticleService';
import { diff } from './contentAccess';
import { newOrder } from './ordering';
import { HttpError } from '../utils/httpError';
import { slugify } from '../utils/slug';
import { FieldErrors, number, oneOf, text, url } from '../utils/validate';

type Actor = { _id: Types.ObjectId | string };

export const COACH_PROFILE_LIMITS = { headline: 80, bio: 1500, minBio: 80, experience: 60 } as const;
/** What a profile still needs before it can be on the website. */
export type CoachProfileBlocker = 'photo' | 'headline' | 'bio';
/** draft: off the website, by the coach's choice. live: on it. hidden: an admin took it off. */
export type CoachProfileStatus = 'draft' | 'live' | 'hidden';

const NOT_FOUND = 'This coach profile does not exist.';
const NO_COACH = 'This coach is not on the website.';
const USER_FIELDS = 'first_name last_name username profile_image account_type accountStatus coachApproval';
const ORDER = { order: 1 as const, publishedAt: 1 as const, _id: 1 as const };
const LIVE = { isPublished: true, hiddenAt: null };

/** Which address each social link must point to, so its icon on the website is the right one. */
const SOCIAL_HOSTS: Record<Exclude<CoachSocial, 'website'>, string[]> = {
    instagram: ['instagram.com'],
    facebook: ['facebook.com', 'fb.com'],
    youtube: ['youtube.com', 'youtu.be'],
    tiktok: ['tiktok.com'],
};

export interface CoachProfileView {
    /** null until the coach saves their profile for the first time. */
    _id: string | null;
    slug: string | null;
    name: string;
    speciality: CoachSpeciality;
    headline: Bilingual;
    bio: Bilingual;
    experienceYears: number | null;
    photo: string | null;
    socials: Partial<Record<CoachSocial, string>>;
    status: CoachProfileStatus;
    isPublished: boolean;
    publishedAt: Date | null;
    hiddenAt: Date | null;
    blockers: CoachProfileBlocker[];
    updatedAt: Date | null;
}

export interface AdminCoachRow {
    _id: string;
    userId: string;
    name: string;
    username: string;
    slug: string;
    photo: string | null;
    speciality: CoachSpeciality;
    headline: Bilingual;
    /** live and hidden as for the coach; unavailable when the account is suspended or no longer an approved coach. */
    status: CoachProfileStatus | 'unavailable';
    order: number;
    publishedAt: Date | null;
    updatedAt: Date | null;
}

export interface AdminCoachList {
    items: AdminCoachRow[];
    /** Coaches shown on the website now. */
    live: number;
    /** Coaches who saved a profile but keep it off the website. */
    drafts: number;
}

export interface PublicCoachCard {
    slug: string;
    name: string;
    photo: string;
    speciality: CoachSpeciality;
    headline: Bilingual;
    experienceYears?: number;
    socials: Partial<Record<CoachSocial, string>>;
}

export interface PublicChallengeCard {
    title: string;
    image?: string;
    startDate?: Date;
    endDate?: Date;
    durationDays?: number;
    accessType: 'free' | 'premium';
    participantsCount: number;
    /** Relative to now: not started, running, or over. */
    timing: 'upcoming' | 'running' | 'ended';
}

export interface PublicCoach extends PublicCoachCard {
    bio: Bilingual;
    articles: PublicArticleCard[];
    challenges: PublicChallengeCard[];
}

const fullName = (u: any) => `${u?.first_name ?? ''} ${u?.last_name ?? ''}`.trim() || u?.username || '';

/** An approved, active coach account: only these appear on the website. */
const eligible = (u: any) =>
    Boolean(u) && u.account_type === 'coach' && !['pending', 'rejected'].includes(u.coachApproval) && u.accountStatus !== 'suspended';

const clean = (b?: Bilingual): Bilingual => ({ ...(b?.en ? { en: b.en } : {}), ...(b?.ar ? { ar: b.ar } : {}) });
const cleanSocials = (s?: Partial<Record<CoachSocial, string>>) =>
    Object.fromEntries(COACH_SOCIALS.filter((k) => s?.[k]).map((k) => [k, s![k]])) as Partial<Record<CoachSocial, string>>;

function blockers(p: { photo?: string | null; headline?: Bilingual; bio?: Bilingual }): CoachProfileBlocker[] {
    const out: CoachProfileBlocker[] = [];
    if (!p.photo) out.push('photo');
    if (!p.headline?.en && !p.headline?.ar) out.push('headline');
    if (!SITE_LANGUAGES.some((l) => (p.bio?.[l]?.trim().length ?? 0) >= COACH_PROFILE_LIMITS.minBio)) out.push('bio');
    return out;
}

function incomplete(missing: CoachProfileBlocker[], live: boolean) {
    const fields = Object.fromEntries(missing.map((m) => [m, m === 'bio' ? 'too_short' : 'required']));
    return new HttpError(
        400,
        'incomplete',
        live
            ? 'A profile on the website needs a photo, a headline and a bio. Take it off the website first to remove them.'
            : 'Add a photo, a headline and a bio of at least 80 characters before showing your profile on the website.',
        fields,
    );
}

const statusOf = (p: any): CoachProfileStatus => (p.isPublished ? (p.hiddenAt ? 'hidden' : 'live') : 'draft');

function card(p: any): PublicCoachCard {
    return {
        slug: p.slug,
        name: fullName(p.userId),
        photo: p.photo,
        speciality: p.speciality,
        headline: clean(p.headline),
        ...(p.experienceYears != null ? { experienceYears: p.experienceYears } : {}),
        socials: cleanSocials(p.socials),
    };
}

/** Profiles on the website now: live, complete (checked when they went live), and of an approved, active coach. */
async function visible(filter: Record<string, unknown> = {}): Promise<any[]> {
    const rows = await CoachProfile.find({ ...LIVE, ...filter }).sort(ORDER).populate('userId', USER_FIELDS).lean();
    return rows.filter((p: any) => eligible(p.userId));
}

/** The website pages of these coaches, by user id; coaches without a page are left out. */
export async function publicCoachSlugs(userIds: string[]): Promise<Map<string, string>> {
    const ids = [...new Set(userIds)].filter((id) => Types.ObjectId.isValid(id));
    if (ids.length === 0) return new Map();
    const rows = await visible({ userId: { $in: ids.map((id) => new Types.ObjectId(id)) } });
    return new Map(rows.map((p) => [String(p.userId._id), p.slug]));
}

function challengeCard(c: any, now: Date): PublicChallengeCard {
    const start = c.period?.startDate ? new Date(c.period.startDate) : undefined;
    const end = c.period?.endDate ? new Date(c.period.endDate) : undefined;
    const timing = start && start > now ? 'upcoming' : end && end < now ? 'ended' : 'running';
    return {
        title: c.title,
        ...(c.image ? { image: c.image } : {}),
        ...(start ? { startDate: start } : {}),
        ...(end ? { endDate: end } : {}),
        ...(c.durationDays ? { durationDays: c.durationDays } : {}),
        accessType: c.accessType === 'premium' ? 'premium' : 'free',
        participantsCount: c.participantsCount ?? 0,
        timing,
    };
}

/**
 * Coaches' profiles for the public website. A coach writes theirs and puts it on the website
 * themselves, once it has a photo, a headline and a bio. Admins choose the order the website
 * shows coaches in, and can take any profile off it.
 */
export default class CoachProfileService {
    constructor(
        private readonly audit: AuditService,
        private readonly articles: ArticleService,
    ) {}

    /* ── The coach's own profile ─────────────────────────────────────── */

    private async account(actor: Actor) {
        const user: any = await User.findById(actor._id).select(USER_FIELDS).lean();
        if (!user || user.account_type !== 'coach') throw new HttpError(403, 'forbidden', 'Only coaches have a website profile.');
        return user;
    }

    private view(user: any, p: any | null): CoachProfileView {
        const base = {
            headline: clean(p?.headline),
            bio: clean(p?.bio),
            photo: p?.photo ?? null,
        };
        return {
            _id: p ? String(p._id) : null,
            slug: p?.slug ?? null,
            name: fullName(user),
            speciality: p?.speciality ?? 'training',
            ...base,
            experienceYears: p?.experienceYears ?? null,
            socials: cleanSocials(p?.socials),
            status: p ? statusOf(p) : 'draft',
            isPublished: Boolean(p?.isPublished),
            publishedAt: p?.publishedAt ?? null,
            hiddenAt: p?.hiddenAt ?? null,
            blockers: blockers(base),
            updatedAt: p?.updatedAt ?? null,
        };
    }

    async mine(actor: Actor): Promise<CoachProfileView> {
        const user = await this.account(actor);
        const p = await CoachProfile.findOne({ userId: user._id }).lean();
        return this.view(user, p);
    }

    private parse(body: any) {
        const e = new FieldErrors();
        const lang = (field: 'headline' | 'bio', max: number): Bilingual => {
            const value = body?.[field] && typeof body[field] === 'object' ? body[field] : {};
            const out: Bilingual = {};
            for (const l of SITE_LANGUAGES as readonly SiteLanguage[]) {
                const v = text(e, `${field}.${l}`, value[l], { max });
                if (v) out[l] = v;
            }
            return out;
        };
        const socials: Partial<Record<CoachSocial, string>> = {};
        const sentSocials = body?.socials && typeof body.socials === 'object' ? body.socials : {};
        for (const key of COACH_SOCIALS) {
            const field = `socials.${key}`;
            const v = url(e, field, sentSocials[key]);
            if (!v) continue;
            if (key !== 'website') {
                const host = new URL(v).hostname.toLowerCase().replace(/^(www\.|m\.)/, '');
                if (!SOCIAL_HOSTS[key].some((h) => host === h || host.endsWith(`.${h}`))) {
                    e.add(field, 'wrong_site');
                    continue;
                }
            }
            socials[key] = v;
        }
        const out = {
            speciality: oneOf(e, 'speciality', body?.speciality, COACH_SPECIALITIES, { required: true }),
            headline: lang('headline', COACH_PROFILE_LIMITS.headline),
            bio: lang('bio', COACH_PROFILE_LIMITS.bio),
            experienceYears: number(e, 'experienceYears', body?.experienceYears, { min: 0, max: COACH_PROFILE_LIMITS.experience, integer: true }),
            photo: url(e, 'photo', body?.photo),
            socials,
        };
        e.throwIfAny();
        return out;
    }

    /** Saves the whole form. A profile on the website keeps what it needs to stay there. */
    async save(actor: Actor, body: any): Promise<CoachProfileView> {
        const user = await this.account(actor);
        const input = this.parse(body ?? {});
        const current: any = await CoachProfile.findOne({ userId: user._id }).lean();

        if (current?.isPublished) {
            const missing = blockers(input);
            if (missing.length) throw incomplete(missing, true);
        }

        const doc = {
            speciality: input.speciality!,
            headline: input.headline,
            bio: input.bio,
            socials: input.socials,
        };
        const set: Record<string, unknown> = { ...doc };
        const unset: Record<string, 1> = {};
        if (input.experienceYears != null) set.experienceYears = input.experienceYears;
        else unset.experienceYears = 1;
        if (input.photo) set.photo = input.photo;
        else unset.photo = 1;

        if (!current) {
            const _id = new Types.ObjectId();
            const create = (long: boolean) =>
                CoachProfile.create({
                    _id,
                    userId: user._id,
                    slug: `${slugify(fullName(user)) || 'coach'}-${long ? String(_id) : String(_id).slice(-6)}`,
                    ...doc,
                    ...(input.experienceYears != null ? { experienceYears: input.experienceYears } : {}),
                    ...(input.photo ? { photo: input.photo } : {}),
                });
            let created;
            try {
                created = await create(false);
            } catch (error: any) {
                if (error?.code !== 11000) throw error;
                // Saved twice at once: the other save made the profile, so this one updates it.
                if (error.keyPattern?.userId) return this.save(actor, body);
                created = await create(true);
            }
            await this.audit.record({ actorId: actor._id, action: 'coach_profile.updated', targetType: 'coach_profile', targetId: created._id as Types.ObjectId, targetLabel: fullName(user) });
            return this.view(user, created.toObject());
        }

        const before = {
            speciality: current.speciality,
            headline: clean(current.headline),
            bio: clean(current.bio),
            experienceYears: current.experienceYears ?? null,
            photo: current.photo ?? null,
            socials: cleanSocials(current.socials),
        };
        const after = { ...doc, experienceYears: input.experienceYears ?? null, photo: input.photo ?? null };
        const changes = diff(before, after, Object.keys(after), ['speciality', 'experienceYears']);
        if (Object.keys(changes).length === 0) return this.view(user, current);

        await CoachProfile.updateOne({ _id: current._id }, { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) });
        await this.audit.record({ actorId: actor._id, action: 'coach_profile.updated', targetType: 'coach_profile', targetId: current._id, targetLabel: fullName(user), changes });
        return this.view(user, await CoachProfile.findById(current._id).lean());
    }

    /** The coach puts their profile on the website, or takes it off. */
    async setPublished(actor: Actor, published: unknown): Promise<CoachProfileView> {
        if (typeof published !== 'boolean') throw new HttpError(400, 'invalid_input', 'Say whether the profile should be on the website.', { published: 'invalid' });
        const user = await this.account(actor);
        const current: any = await CoachProfile.findOne({ userId: user._id }).lean();
        if (!current) throw new HttpError(400, 'incomplete', 'Save your profile first.', { photo: 'required', headline: 'required', bio: 'required' });
        if (Boolean(current.isPublished) === published) return this.view(user, current);

        const set: Record<string, unknown> = { isPublished: published };
        if (published) {
            const missing = blockers(current);
            if (missing.length) throw incomplete(missing, false);
            if (!current.publishedAt) {
                set.publishedAt = new Date();
                // A coach new to the website goes after the others; admins can move them.
                const last: any = await CoachProfile.findOne({ publishedAt: { $ne: null }, _id: { $ne: current._id } }).sort({ order: -1 }).select('order').lean();
                set.order = (last?.order ?? -1) + 1;
            }
        }
        await CoachProfile.updateOne({ _id: current._id }, { $set: set });
        await this.audit.record({
            actorId: actor._id,
            action: published ? 'coach_profile.published' : 'coach_profile.unpublished',
            targetType: 'coach_profile',
            targetId: current._id,
            targetLabel: fullName(user),
            changes: { isPublished: { from: !published, to: published } },
        });
        return this.view(user, await CoachProfile.findById(current._id).lean());
    }

    /** For the coach's overview: where their profile stands. */
    async summary(actor: Actor): Promise<{ status: CoachProfileStatus | 'none'; blockers: CoachProfileBlocker[]; slug: string | null }> {
        const p: any = await CoachProfile.findOne({ userId: actor._id }).lean();
        if (!p) return { status: 'none', blockers: ['photo', 'headline', 'bio'], slug: null };
        return { status: statusOf(p), blockers: blockers(p), slug: p.slug };
    }

    /* ── Admin: the coaches on the website ───────────────────────────── */

    async adminList(): Promise<AdminCoachList> {
        const [rows, drafts] = await Promise.all([
            CoachProfile.find({ isPublished: true }).sort(ORDER).populate('userId', USER_FIELDS).lean(),
            CoachProfile.countDocuments({ isPublished: false }),
        ]);
        const items: AdminCoachRow[] = rows.map((p: any) => ({
            _id: String(p._id),
            userId: String(p.userId?._id ?? p.userId),
            name: fullName(p.userId),
            username: p.userId?.username ?? '',
            slug: p.slug,
            photo: p.photo ?? null,
            speciality: p.speciality,
            headline: clean(p.headline),
            status: eligible(p.userId) ? statusOf(p) : 'unavailable',
            order: p.order ?? 0,
            publishedAt: p.publishedAt ?? null,
            updatedAt: p.updatedAt ?? null,
        }));
        return { items, live: items.filter((c) => c.status === 'live').length, drafts };
    }

    /** Takes a coach's profile off the website, or puts it back. The coach's own choice is kept. */
    async setHidden(actor: Actor, id: string, hidden: unknown): Promise<AdminCoachList> {
        if (typeof hidden !== 'boolean') throw new HttpError(400, 'invalid_input', 'Say whether to hide this coach.', { hidden: 'invalid' });
        const current: any = await CoachProfile.findById(id).populate('userId', USER_FIELDS).lean();
        if (!current || !current.isPublished) throw new HttpError(404, 'not_found', NOT_FOUND);
        if (Boolean(current.hiddenAt) !== hidden) {
            await CoachProfile.updateOne(
                { _id: current._id },
                hidden ? { $set: { hiddenAt: new Date(), hiddenBy: new Types.ObjectId(String(actor._id)) } } : { $unset: { hiddenAt: 1, hiddenBy: 1 } },
            );
            await this.audit.record({
                actorId: actor._id,
                action: hidden ? 'website.coach_hidden' : 'website.coach_shown',
                targetType: 'coach_profile',
                targetId: current._id,
                targetLabel: fullName(current.userId),
            });
        }
        return this.adminList();
    }

    /** `ids` is every coach on the admin list, in the order the website should show them. */
    async reorder(actor: Actor, ids: unknown): Promise<AdminCoachList> {
        const all = await CoachProfile.find({ isPublished: true }).select('_id').lean();
        const list = newOrder(all.map((p) => String(p._id)), ids);
        await CoachProfile.bulkWrite(list.map((id, order) => ({ updateOne: { filter: { _id: new Types.ObjectId(id) }, update: { $set: { order } } } })));
        await this.audit.record({ actorId: actor._id, action: 'website.coaches_reordered', targetType: 'coach_profile', targetLabel: `${list.length}` });
        return this.adminList();
    }

    /* ── The website ─────────────────────────────────────────────────── */

    async publicList(): Promise<PublicCoachCard[]> {
        return (await visible()).map(card);
    }

    /** A coach's page: their profile, their latest articles, and their challenges, current ones first. */
    async publicGet(slug: string): Promise<PublicCoach> {
        const [p] = await visible({ slug: String(slug).slice(0, 200) });
        if (!p) throw new HttpError(404, 'not_found', NO_COACH);
        const now = new Date();
        const [articles, challenges] = await Promise.all([
            this.articles.publicByAuthor(p.userId._id, 6),
            Challenge.find({ createdBy: p.userId._id, isPublished: true, archivedAt: null })
                .select('title image period durationDays accessType participantsCount')
                .sort({ 'period.startDate': -1 })
                .limit(24)
                .lean(),
        ]);
        const cards = challenges.map((c) => challengeCard(c, now));
        const rank = { running: 0, upcoming: 1, ended: 2 } as const;
        // Running first, then upcoming (soonest first), then the most recent ended ones.
        cards.sort((a, b) => {
            if (a.timing !== b.timing) return rank[a.timing] - rank[b.timing];
            const at = (c: PublicChallengeCard) => (c.timing === 'upcoming' ? c.startDate?.getTime() ?? 0 : -(c.endDate?.getTime() ?? 0));
            return at(a) - at(b);
        });
        return { ...card(p), bio: clean(p.bio), articles, challenges: cards.slice(0, 6) };
    }
}
