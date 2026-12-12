import { PipelineStage, Types } from 'mongoose';
import DailyLogin from '@/infrastructure/database/models/dailyLoginModel';
import DailyMeals from '@/infrastructure/database/models/dailyMealsModel';
import DailyTrainingPlanner from '@/infrastructure/database/models/dailyTrainingPlannerModel';
import User from '@/infrastructure/database/models/userModel';
import UserChallenge from '@/infrastructure/database/models/userChallengeModel';
import { weekStart } from './AdminStatsService';
import { HttpError } from '../utils/httpError';
import { ListQuery, ListResult, SortSpec, listResult, searchFilter } from '../utils/listQuery';

type Actor = { _id: Types.ObjectId | string };

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
/** Weeks of activity on a member's page, oldest first; the last one is the current week, still running. */
export const MEMBER_WEEKS = 8;
const NOT_FOUND = "This member doesn't exist, or isn't assigned to you.";

export const MEMBER_SORTS: Record<string, SortSpec> = {
    name: { first_name: 1, last_name: 1, _id: 1 },
    recent: { lastVisit: -1, first_name: 1, _id: 1 },
    joined: { joinedAt: -1, _id: -1 },
};
export const MEMBER_ACTIVITY = ['all', 'active', 'quiet'] as const;
export type MemberActivity = (typeof MEMBER_ACTIVITY)[number];

export interface MemberRow {
    _id: string;
    name: string;
    photo: string | null;
    joinedAt: Date;
    plan: string;
    suspended: boolean;
    goal: string | null;
    lastVisit: Date | null;
    /** Days in a row they opened the app, while that run is still going (they came today or yesterday). */
    streak: number;
    /** In the last 7 days. */
    week: { workouts: number; meals: number };
    activeChallenges: number;
}

export type MemberList = ListResult<MemberRow> & { counts: Record<MemberActivity, number> };

export interface MemberChallenge {
    title: string;
    image: string | null;
    status: 'in_progress' | 'completed' | 'abandoned';
    daysDone: number;
    durationDays: number | null;
    points: number;
    joinedAt: Date;
    completedAt: Date | null;
}

export interface MemberDetail {
    _id: string;
    name: string;
    photo: string | null;
    age: number | null;
    gender: string | null;
    city: string | null;
    country: string | null;
    joinedAt: Date;
    plan: string;
    suspended: boolean;
    body: { weight: number | null; height: number | null; fats: string | null; goal: string | null; weightGoal: number | null };
    lastVisit: Date | null;
    streak: number;
    week: { workouts: number; meals: number };
    weeks: string[];
    workouts: number[];
    meals: number[];
    recentWorkouts: Array<{ name: string; date: Date; duration: number | null }>;
    challenges: MemberChallenge[];
}

const startOfDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const fullName = (u: any) => `${u?.first_name ?? ''} ${u?.last_name ?? ''}`.trim() || u?.username || '';
/** A streak counts while it is unbroken: the last visit was today or yesterday (UTC days). */
const liveStreak = (last: Date | null | undefined, count: number | undefined, now: Date) =>
    last && last >= new Date(startOfDay(now).getTime() - DAY_MS) ? count ?? 0 : 0;
const joinedAt = (u: any): Date => u.createdAt ?? new Types.ObjectId(String(u._id)).getTimestamp();
/** "The last 7 days": today and the six days before it, in UTC days like the rest of the app. */
const lastSevenDays = (now: Date) => new Date(startOfDay(now).getTime() - 6 * DAY_MS);

/** Meals marked as eaten, by member, from `from` on: when they logged them, or the plan's day for older logs. */
function mealsPipeline(ids: Types.ObjectId[], from: Date, group: unknown): PipelineStage[] {
    return [
        { $match: { userId: { $in: ids }, 'meals.status': 'completed' } },
        { $unwind: '$meals' },
        { $match: { 'meals.status': 'completed' } },
        { $project: { userId: 1, at: { $ifNull: ['$meals.logged_at', '$date'] } } },
        { $match: { at: { $gte: from } } },
        { $group: { _id: group, n: { $sum: 1 } } },
    ];
}

/**
 * A coach's members: the members admins assigned to them. Coaches see how each member is doing
 * (visits, workouts, meals, challenges) and their goal, but never their email address or payments.
 */
export default class CoachMembersService {
    async list(actor: Actor, q: ListQuery, f: { activity?: string }): Promise<MemberList> {
        const now = new Date();
        const weekAgo = lastSevenDays(now);
        const activity: MemberActivity = MEMBER_ACTIVITY.includes(f.activity as MemberActivity) ? (f.activity as MemberActivity) : 'all';
        const match = {
            assignedCoachId: new Types.ObjectId(String(actor._id)),
            account_type: 'client',
            ...searchFilter(q.search, ['first_name', 'last_name']),
        };
        const withVisits: PipelineStage[] = [
            { $match: match },
            { $lookup: { from: DailyLogin.collection.name, localField: '_id', foreignField: 'userId', as: 'login' } },
            {
                $addFields: {
                    lastVisit: { $first: '$login.lastLoginDate' },
                    streakCount: { $first: '$login.streakCount' },
                    joinedAt: { $ifNull: ['$createdAt', { $toDate: '$_id' }] },
                },
            },
        ];
        const quiet = { $or: [{ lastVisit: { $lt: weekAgo } }, { lastVisit: null }] };
        const activityMatch = activity === 'active' ? { lastVisit: { $gte: weekAgo } } : activity === 'quiet' ? quiet : {};

        const [page] = await User.aggregate([
            ...withVisits,
            {
                $facet: {
                    items: [
                        { $match: activityMatch },
                        { $sort: q.sort },
                        { $skip: q.skip },
                        { $limit: q.limit },
                        {
                            $project: {
                                first_name: 1, last_name: 1, username: 1, profile_image: 1, subscriptionTier: 1, accountStatus: 1,
                                'client.personal_goals.goal': 1, lastVisit: 1, streakCount: 1, joinedAt: 1,
                            },
                        },
                    ],
                    total: [{ $match: activityMatch }, { $count: 'n' }],
                    counts: [
                        {
                            $group: {
                                _id: null,
                                all: { $sum: 1 },
                                active: { $sum: { $cond: [{ $gte: ['$lastVisit', weekAgo] }, 1, 0] } },
                            },
                        },
                    ],
                },
            },
        ]);
        const users: any[] = page?.items ?? [];
        const all = page?.counts?.[0]?.all ?? 0;
        const active = page?.counts?.[0]?.active ?? 0;
        const ids = users.map((u) => u._id as Types.ObjectId);

        const [workouts, meals, challenges] = ids.length
            ? await Promise.all([
                  DailyTrainingPlanner.aggregate([{ $match: { userId: { $in: ids }, isCompleted: true, date: { $gte: weekAgo } } }, { $group: { _id: '$userId', n: { $sum: 1 } } }]),
                  DailyMeals.aggregate(mealsPipeline(ids, weekAgo, '$userId')),
                  UserChallenge.aggregate([{ $match: { userId: { $in: ids }, status: 'in_progress' } }, { $group: { _id: '$userId', n: { $sum: 1 } } }]),
              ])
            : [[], [], []];
        const byUser = (rows: Array<{ _id: unknown; n: number }>) => new Map(rows.map((r) => [String(r._id), r.n]));
        const w = byUser(workouts);
        const m = byUser(meals);
        const c = byUser(challenges);

        const items: MemberRow[] = users.map((u) => ({
            _id: String(u._id),
            name: fullName(u),
            photo: u.profile_image || null,
            joinedAt: u.joinedAt,
            plan: u.subscriptionTier ?? 'standard',
            suspended: u.accountStatus === 'suspended',
            goal: u.client?.personal_goals?.goal ?? null,
            lastVisit: u.lastVisit ?? null,
            streak: liveStreak(u.lastVisit, u.streakCount, now),
            week: { workouts: w.get(String(u._id)) ?? 0, meals: m.get(String(u._id)) ?? 0 },
            activeChallenges: c.get(String(u._id)) ?? 0,
        }));
        return { ...listResult(items, page?.total?.[0]?.n ?? 0, q), counts: { all, active, quiet: all - active } };
    }

    /** For the coach's overview: how many members, and how many opened the app this week. */
    async summary(actor: Actor): Promise<{ members: number; active: number }> {
        const weekAgo = lastSevenDays(new Date());
        const ids = await User.find({ assignedCoachId: new Types.ObjectId(String(actor._id)), account_type: 'client' }).distinct('_id');
        const active = ids.length ? await DailyLogin.countDocuments({ userId: { $in: ids }, lastLoginDate: { $gte: weekAgo } }) : 0;
        return { members: ids.length, active };
    }

    async get(actor: Actor, id: string): Promise<MemberDetail> {
        const u: any = await User.findOne({ _id: id, assignedCoachId: new Types.ObjectId(String(actor._id)), account_type: 'client' })
            .select('first_name last_name username profile_image age gender city country createdAt subscriptionTier accountStatus client')
            .lean();
        if (!u) throw new HttpError(404, 'not_found', NOT_FOUND);

        const now = new Date();
        const weekAgo = lastSevenDays(now);
        const from = new Date(weekStart(now).getTime() - (MEMBER_WEEKS - 1) * WEEK_MS);
        const weeks = Array.from({ length: MEMBER_WEEKS }, (_, i) => new Date(from.getTime() + i * WEEK_MS).toISOString().slice(0, 10));
        const weekIndex = { $floor: { $divide: [{ $subtract: ['$at', from] }, WEEK_MS] } };

        const [login, workoutWeeks, mealWeeks, workoutsThisWeek, mealsThisWeek, recent, joined] = await Promise.all([
            DailyLogin.findOne({ userId: u._id }).lean(),
            DailyTrainingPlanner.aggregate([
                { $match: { userId: u._id, isCompleted: true, date: { $gte: from } } },
                { $project: { at: '$date' } },
                { $group: { _id: weekIndex, n: { $sum: 1 } } },
            ]),
            DailyMeals.aggregate(mealsPipeline([u._id], from, weekIndex)),
            DailyTrainingPlanner.countDocuments({ userId: u._id, isCompleted: true, date: { $gte: weekAgo } }),
            DailyMeals.aggregate(mealsPipeline([u._id], weekAgo, null)),
            DailyTrainingPlanner.find({ userId: u._id, isCompleted: true }).sort({ date: -1 }).limit(5).select('name date duration').lean(),
            UserChallenge.find({ userId: u._id }).sort({ joinedAt: -1 }).limit(20).populate('challengeId', 'title image durationDays').lean(),
        ]);

        const series = (rows: Array<{ _id: number; n: number }>) => {
            const out = new Array<number>(MEMBER_WEEKS).fill(0);
            for (const r of rows) if (Number.isInteger(r._id) && r._id >= 0 && r._id < MEMBER_WEEKS) out[r._id] += r.n;
            return out;
        };
        const client = u.client ?? {};
        return {
            _id: String(u._id),
            name: fullName(u),
            photo: u.profile_image || null,
            age: u.age ?? null,
            gender: u.gender ?? null,
            city: u.city || null,
            country: u.country || null,
            joinedAt: joinedAt(u),
            plan: u.subscriptionTier ?? 'standard',
            suspended: u.accountStatus === 'suspended',
            body: {
                weight: client.weight ?? null,
                height: client.height ?? null,
                fats: client.fats ?? null,
                goal: client.personal_goals?.goal ?? null,
                weightGoal: client.personal_goals?.weight_goal ?? null,
            },
            lastVisit: (login as any)?.lastLoginDate ?? null,
            streak: liveStreak((login as any)?.lastLoginDate, (login as any)?.streakCount, now),
            week: { workouts: workoutsThisWeek, meals: mealsThisWeek[0]?.n ?? 0 },
            weeks,
            workouts: series(workoutWeeks),
            meals: series(mealWeeks),
            recentWorkouts: recent.map((r: any) => ({ name: r.name, date: r.date, duration: r.duration ?? null })),
            challenges: joined
                .filter((j: any) => j.challengeId)
                .map((j: any) => ({
                    title: j.challengeId.title,
                    image: j.challengeId.image ?? null,
                    status: j.status,
                    daysDone: j.completedDays?.length ?? 0,
                    durationDays: j.challengeId.durationDays ?? null,
                    points: j.earnedPoints ?? 0,
                    joinedAt: j.joinedAt,
                    completedAt: j.completedAt ?? null,
                })),
        };
    }
}
