import { PipelineStage } from 'mongoose';
import DailyLogin from '@/infrastructure/database/models/dailyLoginModel';
import DailyMeals from '@/infrastructure/database/models/dailyMealsModel';
import DailyTrainingPlanner from '@/infrastructure/database/models/dailyTrainingPlannerModel';
import Subscription from '@/infrastructure/database/models/subscriptionModel';
import User from '@/infrastructure/database/models/userModel';
import UserChallenge from '@/infrastructure/database/models/userChallengeModel';
import AdminSubscriptionService from './AdminSubscriptionService';
import { approvedCoach } from './AdminUserService';
import { FREE_ACCESS_GATEWAY } from '@/domain/constants/PlanConstants';

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
export const STATS_WEEKS = 12;

/** Monday 00:00 UTC of the week `date` falls in. */
export function weekStart(date: Date): Date {
    const midnight = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    const sinceMonday = (new Date(midnight).getUTCDay() + 6) % 7;
    return new Date(midnight - sinceMonday * DAY_MS);
}

export interface AdminStats {
    generatedAt: Date;
    /** Monday 00:00 UTC of each week, oldest first. The last week is the current one, still running. */
    weeks: string[];
    users: { members: number; coaches: number; pendingCoaches: number; admins: number; suspended: number };
    signups: { members: number[]; coaches: number[] };
    /** Members who opened the app, from their login streaks. */
    active: { today: number; week: number; month: number };
    /** paying and mrr count active paid plans only; trials, free access and overdue plans are apart. started: new paid plans per week. */
    subscriptions: { currency: string; paying: number; trialing: number; free: number; problems: number; mrr: number; started: number[] };
    challenges: {
        enrollments: number;
        inProgress: number;
        completed: number;
        abandoned: number;
        /** Members who joined at least one challenge. */
        membersJoined: number;
        joins: number[];
        completions: number[];
    };
    /** Members' own copies of the day's plans: workouts finished, meals logged. */
    workouts: { completed: number; byWeek: number[] };
    meals: { logged: number; byWeek: number[] };
}

/**
 * Groups documents into the stats weeks by a date field and counts them.
 * `dateExpr` is the date as an aggregation expression; documents before the first week are skipped.
 */
function weekly(from: Date, dateExpr: unknown): PipelineStage[] {
    return [
        {
            $group: {
                _id: { $floor: { $divide: [{ $subtract: [dateExpr, from] }, WEEK_MS] } },
                n: { $sum: 1 },
            },
        },
    ];
}

type WeekGroup = { _id: number | { week: number; type?: string }; n: number };

/** Weekly groups as one number per stats week, oldest first; weeks with nothing are 0. */
function series(groups: WeekGroup[], keep: (g: WeekGroup) => boolean = () => true): number[] {
    const out = new Array<number>(STATS_WEEKS).fill(0);
    for (const g of groups) {
        if (!keep(g)) continue;
        const i = typeof g._id === 'number' ? g._id : g._id.week;
        if (Number.isInteger(i) && i >= 0 && i < STATS_WEEKS) out[i] += g.n;
    }
    return out;
}

/**
 * The analytics page: is FitVibe growing? Account counts, weekly sign-ups, members opening the app,
 * paying members, and what members do (challenges, workouts, meals) over the last twelve weeks.
 */
export default class AdminStatsService {
    constructor(private readonly subscriptions: AdminSubscriptionService) {}

    async overview(now = new Date()): Promise<AdminStats> {
        const thisWeek = weekStart(now);
        const from = new Date(thisWeek.getTime() - (STATS_WEEKS - 1) * WEEK_MS);
        const weeks = Array.from({ length: STATS_WEEKS }, (_, i) => new Date(from.getTime() + i * WEEK_MS).toISOString().slice(0, 10));
        const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

        const [
            members,
            coaches,
            pendingCoaches,
            admins,
            suspended,
            signupGroups,
            active,
            subStats,
            startedGroups,
            enrollmentGroups,
            membersJoined,
            joinGroups,
            completionGroups,
            workoutsCompleted,
            workoutGroups,
            mealsLogged,
        ] = await Promise.all([
            User.countDocuments({ account_type: 'client' }),
            User.countDocuments(approvedCoach),
            User.countDocuments({ account_type: 'coach', coachApproval: 'pending' }),
            User.countDocuments({ account_type: 'admin' }),
            User.countDocuments({ accountStatus: 'suspended' }),
            User.aggregate([
                { $match: { createdAt: { $gte: from }, account_type: { $in: ['client', 'coach'] } } },
                {
                    $group: {
                        _id: { week: { $floor: { $divide: [{ $subtract: ['$createdAt', from] }, WEEK_MS] } }, type: '$account_type' },
                        n: { $sum: 1 },
                    },
                },
            ]),
            this.activeMembers(today),
            this.subscriptions.stats(),
            Subscription.aggregate([
                {
                    $match: {
                        createdAt: { $gte: from },
                        gateway: { $ne: FREE_ACCESS_GATEWAY },
                        status: { $nin: ['incomplete', 'incomplete_expired'] },
                    },
                },
                ...weekly(from, '$createdAt'),
            ]),
            UserChallenge.aggregate<{ _id: string; n: number }>([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
            UserChallenge.distinct('userId').then((ids) => ids.length),
            UserChallenge.aggregate([{ $match: { joinedAt: { $gte: from } } }, ...weekly(from, '$joinedAt')]),
            UserChallenge.aggregate([{ $match: { status: 'completed', completedAt: { $gte: from } } }, ...weekly(from, '$completedAt')]),
            DailyTrainingPlanner.countDocuments({ userId: { $exists: true, $ne: null }, isCompleted: true }),
            DailyTrainingPlanner.aggregate([
                { $match: { userId: { $exists: true, $ne: null }, isCompleted: true, date: { $gte: from } } },
                ...weekly(from, '$date'),
            ]),
            this.mealsLogged(from),
        ]);

        const enrollments = { in_progress: 0, completed: 0, abandoned: 0 } as Record<string, number>;
        for (const g of enrollmentGroups) if (g._id in enrollments) enrollments[g._id] = g.n;

        return {
            generatedAt: now,
            weeks,
            users: { members, coaches, pendingCoaches, admins, suspended },
            signups: {
                members: series(signupGroups, (g) => typeof g._id === 'object' && g._id.type === 'client'),
                coaches: series(signupGroups, (g) => typeof g._id === 'object' && g._id.type === 'coach'),
            },
            active,
            subscriptions: {
                currency: subStats.currency,
                paying: subStats.paying,
                trialing: subStats.trialing,
                free: subStats.free,
                problems: subStats.problems,
                mrr: subStats.mrr,
                started: series(startedGroups),
            },
            challenges: {
                enrollments: enrollments.in_progress + enrollments.completed + enrollments.abandoned,
                inProgress: enrollments.in_progress,
                completed: enrollments.completed,
                abandoned: enrollments.abandoned,
                membersJoined,
                joins: series(joinGroups),
                completions: series(completionGroups),
            },
            workouts: { completed: workoutsCompleted, byWeek: series(workoutGroups) },
            meals: mealsLogged,
        };
    }

    /** Members whose last app visit was today, in the last 7 days, and in the last 30 days (UTC days). */
    private async activeMembers(today: Date) {
        const monthStart = new Date(today.getTime() - 29 * DAY_MS);
        const weekStartDay = new Date(today.getTime() - 6 * DAY_MS);
        const [row] = await DailyLogin.aggregate([
            { $match: { lastLoginDate: { $gte: monthStart } } },
            { $lookup: { from: User.collection.name, localField: 'userId', foreignField: '_id', as: 'user', pipeline: [{ $project: { account_type: 1 } }] } },
            { $match: { 'user.account_type': 'client' } },
            {
                $group: {
                    _id: null,
                    month: { $sum: 1 },
                    week: { $sum: { $cond: [{ $gte: ['$lastLoginDate', weekStartDay] }, 1, 0] } },
                    today: { $sum: { $cond: [{ $gte: ['$lastLoginDate', today] }, 1, 0] } },
                },
            },
        ]);
        return { today: row?.today ?? 0, week: row?.week ?? 0, month: row?.month ?? 0 };
    }

    /** Meals members marked as eaten: all time, and per week by when they logged them. */
    private async mealsLogged(from: Date) {
        const [row] = await DailyMeals.aggregate([
            { $match: { userId: { $exists: true, $ne: null }, 'meals.status': 'completed' } },
            { $unwind: '$meals' },
            { $match: { 'meals.status': 'completed' } },
            { $project: { at: { $ifNull: ['$meals.logged_at', '$date'] } } },
            {
                $facet: {
                    total: [{ $count: 'n' }],
                    weeks: [{ $match: { at: { $gte: from } } }, ...(weekly(from, '$at') as any[])],
                },
            },
        ]);
        return { logged: row?.total?.[0]?.n ?? 0, byWeek: series(row?.weeks ?? []) };
    }
}
