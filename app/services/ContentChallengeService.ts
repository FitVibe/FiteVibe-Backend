import { Types } from 'mongoose';
import Challenge from '@/infrastructure/database/models/challengeModel';
import UserChallenge from '@/infrastructure/database/models/userChallengeModel';
import Workout from '@/infrastructure/database/models/workoutModel';
import Meal from '@/infrastructure/database/models/mealModel';
import { Comment, Post, Reaction } from '@/infrastructure/database/models/challengeCommunityModel';
import { delCache } from '@/infrastructure/memcached/memcachedClient';
import AuditService, { AuditEntryView } from './AuditService';
import { ContentActor, PERSON_FIELDS, PersonView, assertCanEdit, canEdit, diff, isAdmin, personView } from './contentAccess';
import { HttpError } from '../utils/httpError';
import { ListQuery, ListResult, listResult, searchFilter } from '../utils/listQuery';
import { FieldErrors, day, number, objectId, oneOf, sent, text, url } from '../utils/validate';

export const CHALLENGE_CATEGORIES = ['workout', 'nutrition', 'hydration', 'mindset'] as const;
export const CHALLENGE_TYPES = ['type1_system_daily_tasks', 'type2_coach_custom_tasks'] as const;
export const ACCESS_TYPES = ['free', 'premium'] as const;
export type ChallengeStatus = 'draft' | 'published' | 'archived';
const MAX_TASKS = 400;
const DAY_MS = 24 * 60 * 60 * 1000;

/** What a challenge still needs before members can see it. */
export type PublishBlocker = 'description' | 'image' | 'bannerImage' | 'categories' | 'durationDays' | 'period' | 'tasks';

export interface ChallengeTaskView {
    dayNumber: number;
    taskType: (typeof CHALLENGE_CATEGORIES)[number];
    title: string;
    description?: string;
    targetPoints: number;
    workout: { _id: string; name: string } | null;
    meal: { _id: string; name: string } | null;
}

export interface ChallengeListItem {
    _id: string;
    title: string;
    image?: string;
    status: ChallengeStatus;
    accessType: 'free' | 'premium';
    categories: string[];
    challengeType: (typeof CHALLENGE_TYPES)[number];
    durationDays?: number;
    period?: { startDate?: Date; endDate?: Date };
    participants: number;
    tasksCount: number;
    createdBy: PersonView | null;
    createdAt?: Date;
    updatedAt?: Date;
}

export interface ChallengeDetail extends ChallengeListItem {
    description?: string;
    bannerImage?: string;
    dailyTasks: ChallengeTaskView[];
    archivedAt?: Date;
    /** The counter the app shows members; it may differ from the real number of enrolments. */
    displayedParticipants: number;
    participantStats: { total: number; in_progress: number; completed: number; abandoned: number };
    publishBlockers: PublishBlocker[];
    canEdit: boolean;
    history: AuditEntryView[];
}

export interface ParticipantView {
    rank: number;
    user: PersonView | null;
    status: 'in_progress' | 'completed' | 'abandoned';
    earnedPoints: number;
    completedDays: number;
    joinedAt?: Date;
    completedAt?: Date;
}

const statusOf = (c: any): ChallengeStatus => (c.archivedAt ? 'archived' : c.isPublished ? 'published' : 'draft');

const STATUS_QUERY: Record<string, Record<string, unknown>> = {
    active: { archivedAt: null },
    draft: { isPublished: false, archivedAt: null },
    published: { isPublished: true, archivedAt: null },
    archived: { archivedAt: { $ne: null } },
    all: {},
};

function blockers(c: any): PublishBlocker[] {
    const out: PublishBlocker[] = [];
    if (!c.description?.trim()) out.push('description');
    if (!c.image) out.push('image');
    if (!c.bannerImage) out.push('bannerImage');
    if (!c.categories?.length) out.push('categories');
    if (!c.durationDays) out.push('durationDays');
    if (!c.period?.startDate || !c.period?.endDate) out.push('period');
    if (c.challengeType === 'type2_coach_custom_tasks' && !c.dailyTasks?.length) out.push('tasks');
    return out;
}

function incomplete(missing: PublishBlocker[]) {
    return new HttpError(
        400,
        'incomplete',
        'This challenge is missing details members need. Add them before publishing.',
        Object.fromEntries(missing.map((m) => [m, 'required'])),
    );
}

function listItem(c: any, participants: number): ChallengeListItem {
    return {
        _id: String(c._id),
        title: c.title,
        image: c.image || undefined,
        status: statusOf(c),
        accessType: c.accessType,
        categories: c.categories ?? [],
        challengeType: c.challengeType,
        durationDays: c.durationDays ?? undefined,
        period: c.period?.startDate || c.period?.endDate ? { startDate: c.period.startDate, endDate: c.period.endDate } : undefined,
        participants,
        tasksCount: c.dailyTasks?.length ?? 0,
        createdBy: personView(c.createdBy),
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
    };
}

const named = (ref: any) => (ref && typeof ref === 'object' && ref.name ? { _id: String(ref._id), name: ref.name } : null);

export default class ContentChallengeService {
    constructor(private readonly audit: AuditService) {}

    /** A coach sees only their own challenges; admins see all, or only theirs with owner=mine. */
    private scope(actor: ContentActor, owner?: string): Record<string, unknown> {
        if (!isAdmin(actor) || owner === 'mine') return { createdBy: new Types.ObjectId(String(actor._id)) };
        return {};
    }

    private async load(actor: ContentActor, id: string) {
        const challenge = await Challenge.findOne({ _id: id, ...this.scope(actor) }).lean();
        if (!challenge) throw new HttpError(404, 'not_found', 'This challenge does not exist.');
        return challenge as any;
    }

    async list(
        actor: ContentActor,
        q: ListQuery,
        filters: { status?: string; access?: string; owner?: string },
    ): Promise<ListResult<ChallengeListItem> & { statusCounts: Record<ChallengeStatus, number> }> {
        const base = this.scope(actor, filters.owner);
        const status = filters.status && STATUS_QUERY[filters.status] ? filters.status : 'active';
        const query: Record<string, unknown> = {
            ...base,
            ...STATUS_QUERY[status],
            ...searchFilter(q.search, ['title', 'description']),
            ...(ACCESS_TYPES.includes(filters.access as any) ? { accessType: filters.access } : {}),
        };

        const [rows, total, draft, published, archived] = await Promise.all([
            Challenge.find(query).sort({ ...q.sort, _id: -1 }).skip(q.skip).limit(q.limit).populate('createdBy', PERSON_FIELDS).lean(),
            Challenge.countDocuments(query),
            Challenge.countDocuments({ ...base, ...STATUS_QUERY.draft }),
            Challenge.countDocuments({ ...base, ...STATUS_QUERY.published }),
            Challenge.countDocuments({ ...base, ...STATUS_QUERY.archived }),
        ]);

        const counts = await UserChallenge.aggregate([
            { $match: { challengeId: { $in: rows.map((r: any) => r._id) } } },
            { $group: { _id: '$challengeId', n: { $sum: 1 } } },
        ]);
        const byId = new Map(counts.map((c: any) => [String(c._id), c.n as number]));

        return {
            ...listResult(rows.map((r: any) => listItem(r, byId.get(String(r._id)) ?? 0)), total, q),
            statusCounts: { draft, published, archived },
        };
    }

    async get(actor: ContentActor, id: string): Promise<ChallengeDetail> {
        const c: any = await Challenge.findOne({ _id: id, ...this.scope(actor) })
            .populate('createdBy', PERSON_FIELDS)
            .populate('dailyTasks.workoutId', 'name')
            .populate('dailyTasks.mealId', 'name')
            .lean();
        if (!c) throw new HttpError(404, 'not_found', 'This challenge does not exist.');

        const [stats, history] = await Promise.all([
            UserChallenge.aggregate([{ $match: { challengeId: c._id } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
            this.audit.list({ skip: 0, limit: 20 }, { targetId: id }),
        ]);
        const participantStats = { total: 0, in_progress: 0, completed: 0, abandoned: 0 };
        for (const s of stats as any[]) {
            participantStats.total += s.n;
            if (s._id in participantStats) (participantStats as any)[s._id] = s.n;
        }

        return {
            ...listItem(c, participantStats.total),
            description: c.description || undefined,
            bannerImage: c.bannerImage || undefined,
            archivedAt: c.archivedAt || undefined,
            dailyTasks: (c.dailyTasks ?? [])
                .map((t: any): ChallengeTaskView => ({
                    dayNumber: t.dayNumber,
                    taskType: t.taskType,
                    title: t.title,
                    description: t.description || undefined,
                    targetPoints: t.targetPoints ?? 20,
                    workout: named(t.workoutId),
                    meal: named(t.mealId),
                }))
                .sort((a: ChallengeTaskView, b: ChallengeTaskView) => a.dayNumber - b.dayNumber),
            displayedParticipants: c.participantsCount ?? 0,
            participantStats,
            publishBlockers: blockers(c),
            canEdit: canEdit(actor, c.createdBy),
            history: history.items,
        };
    }

    /**
     * Reads challenge fields from a request body. With partial, only fields the body names are read
     * (PATCH); otherwise every field is read and title is required (POST).
     */
    private async parse(body: any, partial: boolean) {
        const e = new FieldErrors();
        const has = (f: string) => !partial || sent(body, f);
        const out: Record<string, any> = {};

        if (has('title')) out.title = text(e, 'title', body.title, { required: true, min: 3, max: 120 });
        if (has('description')) out.description = text(e, 'description', body.description, { max: 3000 }) ?? '';
        if (has('image')) out.image = url(e, 'image', body.image) ?? '';
        if (has('bannerImage')) out.bannerImage = url(e, 'bannerImage', body.bannerImage) ?? '';
        if (has('accessType')) out.accessType = oneOf(e, 'accessType', body.accessType, ACCESS_TYPES) ?? 'free';
        if (has('challengeType')) out.challengeType = oneOf(e, 'challengeType', body.challengeType, CHALLENGE_TYPES) ?? 'type1_system_daily_tasks';
        if (has('durationDays')) out.durationDays = number(e, 'durationDays', body.durationDays, { min: 1, max: 365, integer: true }) ?? null;

        if (has('categories')) {
            const list = Array.isArray(body.categories) ? body.categories : body.categories == null ? [] : null;
            if (!list || list.some((c: unknown) => !CHALLENGE_CATEGORIES.includes(c as any))) e.add('categories', 'invalid');
            else out.categories = [...new Set(list)];
        }

        if (has('period')) {
            const p = body.period ?? {};
            const startDate = day(e, 'period.startDate', p.startDate);
            const endDate = day(e, 'period.endDate', p.endDate);
            if (startDate && endDate && endDate < startDate) e.add('period.endDate', 'before_start');
            out.period = { startDate: startDate ?? null, endDate: endDate ?? null };
        }

        if (has('dailyTasks')) {
            const tasks = Array.isArray(body.dailyTasks) ? body.dailyTasks : body.dailyTasks == null ? [] : null;
            if (!tasks) e.add('dailyTasks', 'invalid');
            else if (tasks.length > MAX_TASKS) e.add('dailyTasks', 'too_large');
            else {
                out.dailyTasks = tasks.map((t: any, i: number) => {
                    const at = `dailyTasks.${i}`;
                    return {
                        dayNumber: number(e, `${at}.dayNumber`, t?.dayNumber, { required: true, min: 1, max: 365, integer: true }),
                        taskType: oneOf(e, `${at}.taskType`, t?.taskType, CHALLENGE_CATEGORIES, { required: true }),
                        title: text(e, `${at}.title`, t?.title, { required: true, min: 2, max: 120 }),
                        description: text(e, `${at}.description`, t?.description, { max: 1000 }),
                        workoutId: objectId(e, `${at}.workoutId`, t?.workoutId),
                        mealId: objectId(e, `${at}.mealId`, t?.mealId),
                        targetPoints: number(e, `${at}.targetPoints`, t?.targetPoints, { min: 0, max: 1000, integer: true }) ?? 20,
                    };
                });
                await this.checkTaskRefs(e, out.dailyTasks);
            }
        }

        e.throwIfAny();
        return out;
    }

    /** Linked workouts and meals must exist, or the app would show an empty task. */
    private async checkTaskRefs(e: FieldErrors, tasks: any[]) {
        const workoutIds = [...new Set(tasks.map((t) => t.workoutId).filter(Boolean).map(String))];
        const mealIds = [...new Set(tasks.map((t) => t.mealId).filter(Boolean).map(String))];
        const [workouts, meals] = await Promise.all([
            workoutIds.length ? Workout.find({ _id: { $in: workoutIds } }, '_id').lean() : [],
            mealIds.length ? Meal.find({ _id: { $in: mealIds } }, '_id').lean() : [],
        ]);
        const okW = new Set(workouts.map((w: any) => String(w._id)));
        const okM = new Set(meals.map((m: any) => String(m._id)));
        tasks.forEach((t, i) => {
            if (t.workoutId && !okW.has(String(t.workoutId))) e.add(`dailyTasks.${i}.workoutId`, 'not_found');
            if (t.mealId && !okM.has(String(t.mealId))) e.add(`dailyTasks.${i}.mealId`, 'not_found');
        });
    }

    /** Rules that depend on several fields together, checked on the merged result. */
    private checkCombined(merged: any) {
        const e = new FieldErrors();
        const { startDate, endDate } = merged.period ?? {};
        if (merged.durationDays && startDate && endDate) {
            const span = Math.round((new Date(endDate).getTime() - new Date(startDate).getTime()) / DAY_MS) + 1;
            if (merged.durationDays > span) e.add('durationDays', 'longer_than_period');
        }
        if (merged.challengeType === 'type2_coach_custom_tasks' && merged.durationDays) {
            (merged.dailyTasks ?? []).forEach((t: any, i: number) => {
                if (t.dayNumber > merged.durationDays) e.add(`dailyTasks.${i}.dayNumber`, 'after_last_day');
            });
        }
        e.throwIfAny();
    }

    async create(actor: ContentActor, body: any): Promise<ChallengeDetail> {
        const input = await this.parse(body ?? {}, false);
        if (input.challengeType !== 'type2_coach_custom_tasks') input.dailyTasks = [];
        this.checkCombined(input);

        const created = await Challenge.create({
            ...input,
            period: input.period?.startDate || input.period?.endDate ? input.period : undefined,
            durationDays: input.durationDays ?? undefined,
            createdBy: new Types.ObjectId(String(actor._id)),
            isPublished: false,
            participantsCount: 0,
        });
        await this.audit.record({
            actorId: actor._id,
            action: 'challenge.created',
            targetType: 'challenge',
            targetId: created._id as Types.ObjectId,
            targetLabel: created.title,
        });
        return this.get(actor, String(created._id));
    }

    async update(actor: ContentActor, id: string, body: any): Promise<ChallengeDetail> {
        const current = await this.load(actor, id);
        assertCanEdit(actor, current.createdBy);
        if (current.archivedAt) throw new HttpError(409, 'archived', 'Restore this challenge before changing it.');

        const input = await this.parse(body ?? {}, true);
        const merged = { ...current, ...input };
        // Day-by-day tasks only belong to coach-task challenges; the app ignores them otherwise.
        if (merged.challengeType !== 'type2_coach_custom_tasks' && merged.dailyTasks?.length) {
            input.dailyTasks = [];
            merged.dailyTasks = [];
        }
        this.checkCombined(merged);
        if (current.isPublished) {
            const missing = blockers(merged);
            if (missing.length) throw incomplete(missing);
        }

        const set: Record<string, unknown> = {};
        const unset: Record<string, 1> = {};
        for (const [key, value] of Object.entries(input)) {
            const empty = value === '' || value === null || (key === 'period' && !value?.startDate && !value?.endDate);
            if (empty) unset[key] = 1;
            else set[key] = value;
        }
        if (Object.keys(set).length || Object.keys(unset).length) {
            await Challenge.updateOne({ _id: id }, { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) });
            const changes = diff(current, input, Object.keys(input), ['title', 'accessType', 'challengeType', 'durationDays', 'categories']);
            if (Object.keys(changes).length) {
                await this.audit.record({
                    actorId: actor._id,
                    action: 'challenge.updated',
                    targetType: 'challenge',
                    targetId: current._id,
                    targetLabel: merged.title,
                    changes,
                });
            }
            await delCache(`challenge:leaderboard:${id}`);
        }
        return this.get(actor, id);
    }

    /** draft ⇄ published, anything → archived, archived → draft (restore). */
    async setStatus(actor: ContentActor, id: string, next: unknown): Promise<ChallengeDetail> {
        const e = new FieldErrors();
        const status = oneOf(e, 'status', next, ['draft', 'published', 'archived'] as const, { required: true });
        e.throwIfAny();

        const c = await this.load(actor, id);
        assertCanEdit(actor, c.createdBy);
        const from = statusOf(c);
        if (from === status) return this.get(actor, id);

        let action: 'challenge.published' | 'challenge.unpublished' | 'challenge.archived' | 'challenge.restored';
        if (status === 'published') {
            if (from === 'archived') throw new HttpError(409, 'archived', 'Restore this challenge before publishing it.');
            const missing = blockers(c);
            if (missing.length) throw incomplete(missing);
            await Challenge.updateOne({ _id: id }, { $set: { isPublished: true } });
            action = 'challenge.published';
        } else if (status === 'archived') {
            await Challenge.updateOne({ _id: id }, { $set: { isPublished: false, archivedAt: new Date() } });
            action = 'challenge.archived';
        } else if (from === 'archived') {
            await Challenge.updateOne({ _id: id }, { $unset: { archivedAt: 1 }, $set: { isPublished: false } });
            action = 'challenge.restored';
        } else {
            await Challenge.updateOne({ _id: id }, { $set: { isPublished: false } });
            action = 'challenge.unpublished';
        }

        await this.audit.record({
            actorId: actor._id,
            action,
            targetType: 'challenge',
            targetId: c._id,
            targetLabel: c.title,
            changes: { status: { from, to: status } },
        });
        return this.get(actor, id);
    }

    /** Only challenges nobody joined can be deleted; others are archived, so members keep their progress. */
    async remove(actor: ContentActor, id: string): Promise<void> {
        const c = await this.load(actor, id);
        assertCanEdit(actor, c.createdBy);
        const joined = await UserChallenge.countDocuments({ challengeId: c._id });
        if (joined > 0) {
            throw new HttpError(409, 'has_participants', `${joined} member(s) joined this challenge. Archive it instead, so they keep their progress.`);
        }

        const posts = await Post.find({ challengeId: c._id }, '_id').lean();
        const postIds = posts.map((p: any) => p._id);
        if (postIds.length) {
            await Promise.all([Comment.deleteMany({ postId: { $in: postIds } }), Reaction.deleteMany({ postId: { $in: postIds } })]);
            await Post.deleteMany({ _id: { $in: postIds } });
        }
        await Challenge.deleteOne({ _id: c._id });
        await delCache(`challenge:leaderboard:${id}`);
        await this.audit.record({ actorId: actor._id, action: 'challenge.deleted', targetType: 'challenge', targetId: c._id, targetLabel: c.title });
    }

    async participants(actor: ContentActor, id: string, q: ListQuery, filters: { status?: string }): Promise<ListResult<ParticipantView>> {
        const c = await this.load(actor, id);
        const query: Record<string, unknown> = { challengeId: c._id };
        if (['in_progress', 'completed', 'abandoned'].includes(filters.status ?? '')) query.status = filters.status;

        const [rows, total] = await Promise.all([
            UserChallenge.find(query).sort({ ...q.sort, _id: 1 }).skip(q.skip).limit(q.limit).populate('userId', PERSON_FIELDS).lean(),
            UserChallenge.countDocuments(query),
        ]);
        const byPoints = 'earnedPoints' in q.sort;
        const items = rows.map(
            (r: any, i: number): ParticipantView => ({
                rank: byPoints ? q.skip + i + 1 : 0,
                user: personView(r.userId),
                status: r.status,
                earnedPoints: r.earnedPoints ?? 0,
                completedDays: r.completedDays?.length ?? 0,
                joinedAt: r.joinedAt,
                completedAt: r.completedAt || undefined,
            }),
        );
        return listResult(items, total, q);
    }
}
