/**
 * Demo data for every collection the base seed leaves empty: members, coaches and an admin,
 * their settings, streaks, water, plan check-ins, challenge progress, community posts with
 * comments, reactions and reports, notifications, subscriptions and payment events,
 * admin messages, the admin audit trail, reminder job history, website contact messages
 * and newsletter subscribers, and for the website: blog articles, testimonials, coach
 * profiles and partner logos.
 *
 * Every demo account uses an @demo.fitvibe.local email. removeDemoData() deletes those
 * accounts and everything tied to them, so the seed can run again without duplicates
 * and without touching real accounts.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import bcrypt from 'bcrypt';
import { Types } from 'mongoose';
import User from '../infrastructure/database/models/userModel';
import UserSettings from '../infrastructure/database/models/userSettingsModel';
import DailyLogin from '../infrastructure/database/models/dailyLoginModel';
import DailyTasks from '../infrastructure/database/models/dailyTasksModel';
import DrinkWaterTask from '../infrastructure/database/models/drinkWaterTaskModel';
import DailyTrainingPlanner from '../infrastructure/database/models/dailyTrainingPlannerModel';
import DailyMeals from '../infrastructure/database/models/dailyMealsModel';
import Workout from '../infrastructure/database/models/workoutModel';
import Meal from '../infrastructure/database/models/mealModel';
import Challenge from '../infrastructure/database/models/challengeModel';
import UserChallenge from '../infrastructure/database/models/userChallengeModel';
import { Post, Comment, Reaction } from '../infrastructure/database/models/challengeCommunityModel';
import Notification from '../infrastructure/database/models/notificationModel';
import Subscription from '../infrastructure/database/models/subscriptionModel';
import PaymentEvent from '../infrastructure/database/models/paymentEventModel';
import Report from '../infrastructure/database/models/reportModel';
import Broadcast from '../infrastructure/database/models/broadcastModel';
import AuditLog from '../infrastructure/database/models/auditLogModel';
import { JobRun, JobRunStats, JobStatus } from '../infrastructure/database/models/jobStatusModel';
import ContactMessage from '../infrastructure/database/models/contactMessageModel';
import NewsletterSubscriber from '../infrastructure/database/models/newsletterSubscriberModel';
import Article from '../infrastructure/database/models/articleModel';
import Testimonial from '../infrastructure/database/models/testimonialModel';
import CoachProfile from '../infrastructure/database/models/coachProfileModel';
import Partner from '../infrastructure/database/models/partnerModel';
import { getObjectUrl, uploadFile } from '../infrastructure/minio/minioClient';

export const DEMO_EMAIL_DOMAIN = 'demo.fitvibe.local';
const DEMO_EMAIL = /@demo\.fitvibe\.local$/;
const DEMO_EVENT = /^evt_demo_/;

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

type Id = Types.ObjectId;
type Lang = 'en' | 'ar';
type Tier = 'standard' | 'professional' | 'ultimate';

/* ── Cleaning ──────────────────────────────────────────────────────────── */

/** Deletes the demo accounts from an earlier run and everything that belongs to them. */
export async function removeDemoData(): Promise<number> {
    await Promise.all([ContactMessage.deleteMany({ email: DEMO_EMAIL }), NewsletterSubscriber.deleteMany({ email: DEMO_EMAIL })]);
    const users = await User.find({ email: DEMO_EMAIL }, '_id').lean();
    const ids = users.map((u) => u._id as Id);
    if (ids.length === 0) {
        await PaymentEvent.deleteMany({ eventId: DEMO_EVENT });
        return 0;
    }
    const mine = { $in: ids };
    const posts = await Post.find({ userId: mine }, '_id').lean();
    const postIds = posts.map((p) => p._id);
    const broadcasts = await Broadcast.find({ sentBy: mine }, '_id').lean();
    const broadcastIds = broadcasts.map((b) => String(b._id));

    await Promise.all([
        Comment.deleteMany({ $or: [{ userId: mine }, { postId: { $in: postIds } }] }),
        Reaction.deleteMany({ $or: [{ userId: mine }, { postId: { $in: postIds } }] }),
        Report.deleteMany({ $or: [{ reporterId: mine }, { authorId: mine }, { postId: { $in: postIds } }] }),
        Notification.deleteMany({ $or: [{ recipientId: mine }, { actorId: mine }, { 'metadata.broadcastId': { $in: broadcastIds } }] }),
        UserChallenge.deleteMany({ userId: mine }),
        UserSettings.deleteMany({ userId: mine }),
        DailyLogin.deleteMany({ userId: mine }),
        DailyTasks.deleteMany({ userId: mine }),
        DrinkWaterTask.deleteMany({ userId: mine }),
        DailyTrainingPlanner.deleteMany({ userId: mine }),
        DailyMeals.deleteMany({ userId: mine }),
        Subscription.deleteMany({ userId: mine }),
        PaymentEvent.deleteMany({ $or: [{ userId: mine }, { eventId: DEMO_EVENT }] }),
        AuditLog.deleteMany({ $or: [{ actorId: mine }, { targetId: mine }, { relatedUserId: mine }] }),
        Broadcast.deleteMany({ sentBy: mine }),
        Challenge.deleteMany({ createdBy: mine }),
        Workout.deleteMany({ createdBy: mine }),
        Meal.deleteMany({ createdBy: mine }),
        Article.deleteMany({ createdBy: mine }),
        Testimonial.deleteMany({ createdBy: mine }),
        CoachProfile.deleteMany({ userId: mine }),
        Partner.deleteMany({ createdBy: mine }),
    ]);
    await Post.deleteMany({ _id: { $in: postIds } });
    await User.deleteMany({ _id: mine });
    return ids.length;
}

/**
 * Removes enrollments, posts, comments, reactions, reports and post notifications whose
 * challenge no longer exists. The seed deletes every challenge before recreating them, so
 * without this their members' progress and posts would be left pointing at nothing.
 */
export async function clearOrphanedChallengeActivity(): Promise<Record<string, number>> {
    const live = (await Challenge.distinct('_id')) as Id[];
    const gone = { $nin: live };
    const posts = await Post.find({ challengeId: gone }, '_id').lean();
    const postIds = posts.map((p) => p._id);
    const [comments, reactions, reports, enrollments, notifications] = await Promise.all([
        Comment.deleteMany({ postId: { $in: postIds } }),
        Reaction.deleteMany({ postId: { $in: postIds } }),
        Report.deleteMany({ challengeId: gone }),
        UserChallenge.deleteMany({ challengeId: gone }),
        Notification.deleteMany({
            type: { $in: ['post_comment', 'post_reaction'] },
            'metadata.challengeId': { $nin: live.map(String) },
        }),
    ]);
    const removedPosts = await Post.deleteMany({ _id: { $in: postIds } });
    return {
        posts: removedPosts.deletedCount,
        comments: comments.deletedCount,
        reactions: reactions.deletedCount,
        reports: reports.deletedCount,
        enrollments: enrollments.deletedCount,
        notifications: notifications.deletedCount,
    };
}

/* ── Seeding ───────────────────────────────────────────────────────────── */

/** What the base seed just created: the shared library, today's plans and the two challenges. */
export interface DemoContext {
    workouts: Array<{ _id: any; video: string }>;
    meals: Array<{ _id: any }>;
    todayPlanner: { date: Date; name: string; duration: number; isFree: boolean; exercises: any[] };
    todayMeals: { date: Date; isFree: boolean; meals: any[] };
    challenges: { hydration: { _id: any }; muscleBurn: { _id: any } };
    media: Record<string, string>;
}

interface Person {
    key: string;
    username: string;
    first: string;
    last: string;
    gender: 'Male' | 'Female';
    age: number;
    city: string;
    country: string;
    type: 'client' | 'coach' | 'admin';
    lang: Lang;
    /** Days since sign-up. */
    joined: number;
    approval?: 'approved' | 'pending' | 'rejected';
    suspended?: boolean;
    coach?: string;
    client?: { weight: number; height: number; fats: string; goal: 'Increase physical fitness' | 'Weight loss' | 'Gain muscle mass'; weightGoal: number };
    /** Litres a day, cup size in ml, minutes between reminders. */
    water?: [number, number, number];
    /** Current streak and how many days ago they last opened the app. */
    streak?: [number, number];
}

const PEOPLE: Person[] = [
    { key: 'admin', username: 'rania.haddad', first: 'Rania', last: 'Haddad', gender: 'Female', age: 36, city: 'Algiers', country: 'Algeria', type: 'admin', lang: 'en', joined: 120 },

    { key: 'karim', username: 'karim.benali', first: 'Karim', last: 'Benali', gender: 'Male', age: 34, city: 'Algiers', country: 'Algeria', type: 'coach', approval: 'approved', lang: 'ar', joined: 100 },
    { key: 'sofia', username: 'sofia.marin', first: 'Sofia', last: 'Marin', gender: 'Female', age: 29, city: 'Lyon', country: 'France', type: 'coach', approval: 'approved', lang: 'en', joined: 75 },
    { key: 'omar', username: 'omar.saidi', first: 'Omar', last: 'Saidi', gender: 'Male', age: 31, city: 'Oran', country: 'Algeria', type: 'coach', approval: 'pending', lang: 'ar', joined: 2 },
    { key: 'hana', username: 'hana.yousef', first: 'Hana', last: 'Yousef', gender: 'Female', age: 27, city: 'Beirut', country: 'Lebanon', type: 'coach', approval: 'rejected', lang: 'en', joined: 12 },
    { key: 'yacine', username: 'yacine.brahimi', first: 'Yacine', last: 'Brahimi', gender: 'Male', age: 38, city: 'Oran', country: 'Algeria', type: 'coach', approval: 'approved', lang: 'ar', joined: 90 },
    { key: 'rayan', username: 'rayan.chaouch', first: 'Rayan', last: 'Chaouch', gender: 'Male', age: 32, city: 'Tunis', country: 'Tunisia', type: 'coach', approval: 'approved', lang: 'ar', joined: 60 },
    { key: 'malik', username: 'malik.durand', first: 'Malik', last: 'Durand', gender: 'Male', age: 36, city: 'Marseille', country: 'France', type: 'coach', approval: 'approved', lang: 'en', joined: 45 },
    { key: 'nassim', username: 'nassim.ferhat', first: 'Nassim', last: 'Ferhat', gender: 'Male', age: 58, city: 'Annaba', country: 'Algeria', type: 'coach', approval: 'approved', lang: 'ar', joined: 30 },

    { key: 'amira', username: 'amira.khelifi', first: 'Amira', last: 'Khelifi', gender: 'Female', age: 26, city: 'Algiers', country: 'Algeria', type: 'client', lang: 'ar', joined: 70, coach: 'karim',
        client: { weight: 64, height: 166, fats: '24%', goal: 'Weight loss', weightGoal: 58 }, water: [2.5, 250, 90], streak: [12, 0] },
    { key: 'youssef', username: 'youssef.amrani', first: 'Youssef', last: 'Amrani', gender: 'Male', age: 31, city: 'Casablanca', country: 'Morocco', type: 'client', lang: 'ar', joined: 40, coach: 'karim',
        client: { weight: 82, height: 178, fats: '18%', goal: 'Gain muscle mass', weightGoal: 86 }, water: [3, 300, 60], streak: [5, 0] },
    { key: 'lucas', username: 'lucas.moreau', first: 'Lucas', last: 'Moreau', gender: 'Male', age: 35, city: 'Montreal', country: 'Canada', type: 'client', lang: 'en', joined: 95, coach: 'karim',
        client: { weight: 90, height: 183, fats: '22%', goal: 'Weight loss', weightGoal: 82 }, streak: [30, 1] },
    { key: 'nour', username: 'nour.haddad', first: 'Nour', last: 'Haddad', gender: 'Female', age: 23, city: 'Tunis', country: 'Tunisia', type: 'client', lang: 'ar', joined: 21, coach: 'yacine',
        client: { weight: 58, height: 162, fats: '21%', goal: 'Increase physical fitness', weightGoal: 58 }, water: [2, 250, 120], streak: [3, 0] },
    { key: 'emma', username: 'emma.laurent', first: 'Emma', last: 'Laurent', gender: 'Female', age: 28, city: 'Paris', country: 'France', type: 'client', lang: 'en', joined: 55, coach: 'sofia',
        client: { weight: 61, height: 170, fats: '23%', goal: 'Increase physical fitness', weightGoal: 60 }, water: [2, 250, 60], streak: [1, 0] },
    { key: 'ines', username: 'ines.ferreira', first: 'Ines', last: 'Ferreira', gender: 'Female', age: 38, city: 'Lisbon', country: 'Portugal', type: 'client', lang: 'en', joined: 4, coach: 'sofia',
        client: { weight: 70, height: 168, fats: '28%', goal: 'Weight loss', weightGoal: 63 }, streak: [4, 0] },
    { key: 'daniel', username: 'daniel.okafor', first: 'Daniel', last: 'Okafor', gender: 'Male', age: 29, city: 'Lagos', country: 'Nigeria', type: 'client', lang: 'en', joined: 85, coach: 'yacine',
        client: { weight: 77, height: 181, fats: '16%', goal: 'Gain muscle mass', weightGoal: 80 }, streak: [1, 9] },
    { key: 'sara', username: 'sara.mansouri', first: 'Sara', last: 'Mansouri', gender: 'Female', age: 33, city: 'Rabat', country: 'Morocco', type: 'client', lang: 'ar', joined: 6, coach: 'rayan',
        client: { weight: 68, height: 164, fats: '27%', goal: 'Weight loss', weightGoal: 62 }, streak: [2, 0] },
    { key: 'adam', username: 'adam.kaci', first: 'Adam', last: 'Kaci', gender: 'Male', age: 24, city: 'Constantine', country: 'Algeria', type: 'client', lang: 'ar', joined: 14, coach: 'karim',
        client: { weight: 70, height: 175, fats: '15%', goal: 'Gain muscle mass', weightGoal: 75 }, water: [2.5, 500, 120], streak: [7, 0] },
    { key: 'maya', username: 'maya.chen', first: 'Maya', last: 'Chen', gender: 'Female', age: 30, city: 'Toronto', country: 'Canada', type: 'client', lang: 'en', joined: 33, coach: 'sofia',
        client: { weight: 55, height: 160, fats: '22%', goal: 'Increase physical fitness', weightGoal: 55 }, streak: [2, 1] },
    { key: 'rami', username: 'rami.saleh', first: 'Rami', last: 'Saleh', gender: 'Male', age: 27, city: 'Amman', country: 'Jordan', type: 'client', lang: 'ar', joined: 18, coach: 'yacine', suspended: true,
        client: { weight: 74, height: 177, fats: '19%', goal: 'Increase physical fitness', weightGoal: 74 } },
    { key: 'walid', username: 'walid.bouzid', first: 'Walid', last: 'Bouzid', gender: 'Male', age: 41, city: 'Sfax', country: 'Tunisia', type: 'client', lang: 'ar', joined: 15, coach: 'karim',
        client: { weight: 95, height: 176, fats: '30%', goal: 'Weight loss', weightGoal: 85 }, streak: [1, 3] },
];

/** Paid plans: the subscription record, the member's plan on their account, and the Stripe events behind it. */
interface PlanSpec {
    who: string;
    tier: Tier;
    status: 'active' | 'trialing' | 'past_due' | 'canceled' | 'incomplete';
    /** Days since the subscription started. */
    started: number;
    /** Days since the current billing period began (renewals are every 30 days). */
    periodStarted?: number;
    periodDays?: number;
    cancelAtPeriodEnd?: boolean;
    /** Free access an admin gave, ending this many days from now. */
    freeDays?: number;
}

const PLANS: PlanSpec[] = [
    { who: 'amira', tier: 'ultimate', status: 'active', started: 70, periodStarted: 10 },
    { who: 'youssef', tier: 'ultimate', status: 'active', started: 25, periodStarted: 25 },
    { who: 'lucas', tier: 'ultimate', status: 'active', started: 95, periodStarted: 5, cancelAtPeriodEnd: true },
    { who: 'emma', tier: 'professional', status: 'past_due', started: 32, periodStarted: 2 },
    { who: 'ines', tier: 'professional', status: 'trialing', started: 4, periodStarted: 4, periodDays: 7 },
    { who: 'daniel', tier: 'ultimate', status: 'canceled', started: 85, periodStarted: 55 },
    { who: 'sara', tier: 'ultimate', status: 'incomplete', started: 1 },
    { who: 'nour', tier: 'ultimate', status: 'active', started: 5, freeDays: 30 },
];

const PRICE_CENTS: Record<Tier, number> = { standard: 0, professional: 4500, ultimate: 6000 };

export async function seedDemoData(ctx: DemoContext): Promise<Record<string, number>> {
    const now = new Date();
    const ago = (days: number, hours = 0, minutes = 0) => new Date(now.getTime() - days * DAY - hours * HOUR - minutes * MINUTE);
    const ahead = (days: number) => new Date(now.getTime() + days * DAY);
    const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    const today = utcDay(now);
    /** A time today (UTC), never later than now. */
    const todayAt = (hour: number, minute = 0) => new Date(Math.min(now.getTime(), today.getTime() + hour * HOUR + minute * MINUTE));
    const excerpt = (text: string, max: number) => {
        const flat = text.replace(/\s+/g, ' ').trim();
        return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
    };

    /* People */

    const taken = await User.find({ username: { $in: PEOPLE.map((p) => p.username) }, email: { $not: DEMO_EMAIL } }, 'username').lean();
    if (taken.length) {
        throw new Error(`These usernames belong to real accounts, so the demo data can't use them: ${taken.map((u) => u.username).join(', ')}`);
    }

    const memberPassword = await bcrypt.hash(process.env.SEED_PASSWORD || 'password123', 10);
    // The demo admin only signs actions in the history; nobody can sign in as it.
    const adminPassword = await bcrypt.hash(crypto.randomBytes(24).toString('base64url'), 10);

    const id: Record<string, Id> = Object.fromEntries(PEOPLE.map((p) => [p.key, new Types.ObjectId()]));
    const person = Object.fromEntries(PEOPLE.map((p) => [p.key, p])) as Record<string, Person>;
    const name = (key: string) => `${person[key].first} ${person[key].last}`;
    const planOf = (key: string) => PLANS.find((s) => s.who === key);
    const accountPlan = (key: string): { tier: Tier; status: string } => {
        const s = planOf(key);
        if (!s || s.status === 'canceled' || s.status === 'incomplete') return { tier: 'standard', status: 'active' };
        return { tier: s.tier, status: s.status };
    };

    await User.insertMany(
        PEOPLE.map((p) => ({
            _id: id[p.key],
            username: p.username,
            email: `${p.username}@${DEMO_EMAIL_DOMAIN}`,
            password: p.type === 'admin' ? adminPassword : memberPassword,
            account_type: p.type,
            first_name: p.first,
            last_name: p.last,
            age: p.age,
            gender: p.gender,
            city: p.city,
            country: p.country,
            email_verified: true,
            accountStatus: p.suspended ? 'suspended' : 'active',
            ...(p.approval ? { coachApproval: p.approval } : {}),
            ...(p.coach ? { assignedCoachId: id[p.coach] } : {}),
            ...(p.client
                ? {
                      client: {
                          weight: p.client.weight,
                          height: p.client.height,
                          fats: p.client.fats,
                          personal_goals: { goal: p.client.goal, weight_goal: p.client.weightGoal },
                      },
                  }
                : {}),
            subscriptionTier: p.type === 'client' ? accountPlan(p.key).tier : 'standard',
            subscriptionStatus: p.type === 'client' ? accountPlan(p.key).status : 'active',
            createdAt: ago(p.joined),
            updatedAt: p.suspended ? ago(2) : ago(Math.min(p.joined, 3)),
        })),
    );
    const members = PEOPLE.filter((p) => p.type === 'client');

    /* Settings, streaks, water */

    await UserSettings.insertMany(
        PEOPLE.filter((p) => p.type !== 'admin').map((p) => ({
            userId: id[p.key],
            water: p.water
                ? { is_active: true, daily_need: p.water[0], cup_size_ml: p.water[1], reminder_interval_minutes: p.water[2], next_reminder_at: new Date(now.getTime() + p.water[2] * MINUTE) }
                : { is_active: false, daily_need: 2, cup_size_ml: 250, reminder_interval_minutes: 60, next_reminder_at: null },
            notifications: { workout_reminders: p.key !== 'maya', meal_reminders: p.key !== 'daniel', community_updates: true },
            preferences: { language: p.lang },
        })),
    );

    await DailyLogin.insertMany(
        members.filter((p) => p.streak).map((p) => ({ userId: id[p.key], streakCount: p.streak![0], lastLoginDate: utcDay(ago(p.streak![1])) })),
    );

    // A week of water for everyone tracking it, and the day's macros from what they logged.
    const waterTasks: any[] = [];
    const dailyTasks: any[] = [];
    const sips = [0.9, 1.1, 0.6, 1.0, 1.2, 0.7, 0.4];
    members.forEach((p, n) => {
        if (!p.water) return;
        const [litres, cup] = p.water;
        for (let d = Math.min(6, p.joined); d >= 0; d--) {
            const date = utcDay(ago(d));
            const cups = Math.round((litres * 1000 * sips[(d + n) % sips.length]) / cup);
            const task = { _id: new Types.ObjectId(), userId: id[p.key], date, quantity_ml: cups * cup };
            waterTasks.push(task);
            dailyTasks.push({
                userId: id[p.key],
                date,
                drinkWaterTaskId: task._id,
                protein: d === 0 ? 35 : 80 + ((d * 7 + n * 5) % 45),
                carbs: d === 0 ? 55 : 150 + ((d * 11 + n * 3) % 70),
                fats: d === 0 ? 8 : 40 + ((d * 5 + n * 7) % 25),
            });
        }
    });
    await DrinkWaterTask.insertMany(waterTasks);
    await DailyTasks.insertMany(dailyTasks);

    // Members' own copies of today's plans: the shared plans stay untouched, as in the app.
    const trainingCopy = (who: string, completedAt: Date) => ({
        userId: id[who],
        date: ctx.todayPlanner.date,
        name: ctx.todayPlanner.name,
        duration: ctx.todayPlanner.duration,
        isFree: ctx.todayPlanner.isFree,
        exercises: ctx.todayPlanner.exercises.map((x: any) => ({
            workoutId: x.workoutId,
            duration: x.duration,
            repeatition: x.repeatition,
            sets: x.sets,
            kilos: x.kilos,
        })),
        isCompleted: true,
        createdAt: completedAt,
        updatedAt: completedAt,
    });
    const trainingCopies = [trainingCopy('amira', todayAt(7, 40)), trainingCopy('youssef', todayAt(6, 15)), trainingCopy('adam', todayAt(9, 5))];
    await DailyTrainingPlanner.insertMany(trainingCopies);

    const mealCopy = (who: string, logged: Record<string, Date>) => ({
        userId: id[who],
        date: ctx.todayMeals.date,
        isFree: ctx.todayMeals.isFree,
        is_complete: false,
        meals: ctx.todayMeals.meals.map((m: any) =>
            logged[m.meal_type]
                ? { meal_type: m.meal_type, mealId: m.mealId, status: 'completed', logged_at: logged[m.meal_type] }
                : { meal_type: m.meal_type, mealId: m.mealId, status: 'pending' },
        ),
        createdAt: Object.values(logged)[0],
        updatedAt: Object.values(logged).slice(-1)[0],
    });
    const mealCopies = [
        mealCopy('amira', { Breakfast: todayAt(8, 10), Lunch: todayAt(12, 45) }),
        mealCopy('emma', { Breakfast: todayAt(7, 30) }),
        mealCopy('youssef', { Breakfast: todayAt(6, 50), Lunch: todayAt(13, 5), Snacks: todayAt(16, 0) }),
    ];
    await DailyMeals.insertMany(mealCopies);

    // Earlier days, so the analytics show weeks of activity: from when each member joined until
    // they last opened the app. Keen members train every other day, the rest every third day.
    const pastTraining: any[] = [];
    const pastMeals: any[] = [];
    const mealTypes: string[] = ctx.todayMeals.meals.map((m: any) => m.meal_type);
    PEOPLE.filter((p) => p.type === 'client' && !p.suspended && p.streak).forEach((p, n) => {
        const cadence = ['amira', 'youssef', 'lucas', 'adam'].includes(p.key) ? 2 : 3;
        for (let d = Math.min(p.joined, 80) - 1; d >= Math.max(1, p.streak![1]); d--) {
            const day = utcDay(ago(d));
            if ((d + n) % cadence === 0) {
                pastTraining.push({ ...trainingCopy(p.key, new Date(day.getTime() + (6 + ((d + n) % 4)) * HOUR)), date: day });
            }
            if ((d + n) % 3 !== 2) {
                const count = 1 + ((d * 7 + n) % Math.min(3, mealTypes.length));
                const logged = Object.fromEntries(mealTypes.slice(0, count).map((type, i) => [type, new Date(day.getTime() + (8 + i * 4) * HOUR)]));
                pastMeals.push({ ...mealCopy(p.key, logged), date: day });
            }
        }
    });
    await DailyTrainingPlanner.insertMany(pastTraining);
    await DailyMeals.insertMany(pastMeals);

    /* Coach content */

    const [hollowHold] = await Workout.insertMany([
        {
            name: 'Hollow Body Hold',
            category: 'Core & Stability',
            difficulty: 'Intermediate',
            video: ctx.workouts[3].video,
            description: '## How to do it\n1. Lie on your back, arms overhead\n2. Lift shoulders and legs a few centimetres off the floor\n3. Press your lower back into the floor and hold\n\n## Breathing\nShort, steady breaths; never hold your breath.',
            place: 'Home',
            isFree: false,
            createdBy: id.karim,
            createdAt: ago(15),
            updatedAt: ago(15),
        },
        {
            name: 'Side Plank Reach',
            category: 'Core & Stability',
            difficulty: 'Intermediate',
            video: ctx.workouts[3].video,
            description: '## How to do it\n1. Side plank on your forearm, hips high\n2. Reach the top arm under your body, then back to the sky\n3. Switch sides after each set',
            place: 'Home',
            isFree: false,
            createdBy: id.karim,
            createdAt: ago(15),
            updatedAt: ago(15),
        },
    ]);
    const [lentilSoup] = await Meal.insertMany([
        {
            name: 'Red lentil soup with lemon',
            carbs: 38,
            protein: 18,
            fats: 6,
            calories: 280,
            ingredients: ['Red lentils 80 g', 'Carrot and onion 120 g', 'Cumin, lemon juice', 'Olive oil 5 ml'],
            isFree: false,
            createdBy: id.sofia,
            createdAt: ago(20),
            updatedAt: ago(20),
        },
    ]);

    const coreTasks = [
        { dayNumber: 1, taskType: 'workout', title: 'Plank: 3 × 30 seconds', workoutId: ctx.workouts[3]._id, targetPoints: 20 },
        { dayNumber: 2, taskType: 'workout', title: 'Hollow body hold: 4 × 20 seconds', workoutId: hollowHold._id, targetPoints: 20 },
        { dayNumber: 3, taskType: 'nutrition', title: 'A protein breakfast', mealId: ctx.meals[0]._id, targetPoints: 20 },
        { dayNumber: 4, taskType: 'hydration', title: 'Two and a half litres of water', targetPoints: 20 },
        { dayNumber: 5, taskType: 'workout', title: 'Push-ups and plank circuit', workoutId: ctx.workouts[0]._id, targetPoints: 20 },
        { dayNumber: 6, taskType: 'nutrition', title: 'Lentil soup for dinner', mealId: lentilSoup._id, targetPoints: 20 },
        { dayNumber: 7, taskType: 'mindset', title: 'Rest day: ten minutes of stretching', targetPoints: 20 },
    ];
    const [core] = await Challenge.insertMany([
        {
            createdBy: id.karim,
            title: 'Core Strength 21',
            description: "Three weeks of short core sessions with Coach Karim: planks, hollow holds, and one simple nutrition habit a day.",
            image: ctx.media['muscle_burn_challenge.png'] || 'https://via.placeholder.com/300x200?text=Core+Strength',
            bannerImage: ctx.media['muscle_burn_banner.png'] || 'https://via.placeholder.com/800x400?text=Core+Strength',
            accessType: 'premium',
            categories: ['workout', 'nutrition'],
            durationDays: 21,
            period: { startDate: utcDay(ago(10)), endDate: utcDay(ahead(11)) },
            isPublished: true,
            challengeType: 'type2_coach_custom_tasks',
            dailyTasks: coreTasks,
            participantsCount: 3,
            createdAt: ago(14),
            updatedAt: ago(10),
        },
        {
            createdBy: id.sofia,
            title: 'Mindful Mornings',
            accessType: 'free',
            categories: ['mindset'],
            isPublished: false,
            challengeType: 'type2_coach_custom_tasks',
            dailyTasks: [{ dayNumber: 1, taskType: 'mindset', title: 'Five minutes of slow breathing before breakfast', targetPoints: 10 }],
            participantsCount: 0,
            createdAt: ago(3),
            updatedAt: ago(1),
        },
    ]);
    const challenge = { hydration: ctx.challenges.hydration._id, muscle: ctx.challenges.muscleBurn._id, core: core._id };

    /* Challenge progress (premium challenges: Ultimate members only, as the app enforces) */

    const days = (from: number, to: number, skip: number[] = []) =>
        Array.from({ length: to - from + 1 }, (_, i) => from + i).filter((d) => !skip.includes(d));
    const enrol = (who: string, where: Id, joinedDaysAgo: number, completed: number[], status: 'in_progress' | 'completed' | 'abandoned' = 'in_progress', finishedDaysAgo?: number) => ({
        userId: id[who],
        challengeId: where,
        joinedAt: ago(joinedDaysAgo),
        completedDays: completed,
        earnedPoints: completed.length * 20,
        status,
        ...(status === 'completed' && finishedDaysAgo !== undefined ? { completedAt: ago(finishedDaysAgo) } : {}),
        createdAt: ago(joinedDaysAgo),
        updatedAt: ago(Math.max(0, joinedDaysAgo - (completed.length ? completed[completed.length - 1] : 1))),
    });
    await UserChallenge.insertMany([
        enrol('amira', challenge.hydration, 9, days(1, 7), 'completed', 2),
        enrol('youssef', challenge.hydration, 4, days(1, 4)),
        enrol('emma', challenge.hydration, 3, [1, 2]),
        enrol('nour', challenge.hydration, 6, days(1, 5)),
        enrol('ines', challenge.hydration, 3, days(1, 3)),
        enrol('lucas', challenge.hydration, 15, [1], 'abandoned'),
        enrol('rami', challenge.hydration, 5, [1]),
        enrol('adam', challenge.hydration, 7, days(1, 6)),
        enrol('maya', challenge.hydration, 2, [1]),

        enrol('amira', challenge.muscle, 12, days(1, 11, [4, 8])),
        enrol('youssef', challenge.muscle, 13, days(1, 12)),
        enrol('lucas', challenge.muscle, 20, days(1, 20)),
        enrol('nour', challenge.muscle, 4, days(1, 3)),
        enrol('daniel', challenge.muscle, 70, [1, 2], 'abandoned'),

        enrol('amira', challenge.core, 9, days(1, 7, [6])),
        enrol('lucas', challenge.core, 10, days(1, 8)),
        enrol('youssef', challenge.core, 2, [1]),
    ]);

    /* Community */

    type Reacts = Array<[string, 'like' | 'fire' | 'clap' | 'muscle']>;
    interface CommentSpec { who: string; text: string; at: Date; hidden?: Date }
    interface PostSpec { key: string; who: string; where: Id; text: string; at: Date; image?: string; reactions?: Reacts; comments?: CommentSpec[]; hidden?: Date }

    const hideSpamAt = ago(2, 1);
    const posts: PostSpec[] = [
        {
            key: 'week', who: 'amira', where: challenge.hydration, at: ago(3),
            text: 'أكملت اليوم السابع! ٢٫٥ لتر كل يوم طوال الأسبوع 💧 السر كان قارورة على المكتب ومنبّه كل ساعة ونصف.',
            reactions: [['youssef', 'fire'], ['nour', 'clap'], ['ines', 'like'], ['adam', 'like']],
            comments: [
                { who: 'youssef', text: 'مبروك! أنا في اليوم الرابع وما زلت مستمراً.', at: ago(2, 20) },
                { who: 'nour', text: 'أحسنتِ يا أميرة 👏 فكرة المنبّه ممتازة', at: ago(2, 10) },
                { who: 'rami', text: 'Cheap premium accounts, 3 months for $5. Check my profile.', at: ago(2, 4), hidden: hideSpamAt },
            ],
        },
        {
            key: 'tips', who: 'emma', where: challenge.hydration, at: ago(1),
            text: 'Day 2 and I keep forgetting to drink in the afternoon. Any tips that actually work?',
            reactions: [['ines', 'like'], ['maya', 'like']],
            comments: [
                { who: 'ines', text: 'Set the water reminder to every 60 minutes. It nags, but it works.', at: ago(0, 22) },
                { who: 'amira', text: 'Keep a big bottle on your desk and refill it at lunch 💧', at: ago(0, 20) },
                { who: 'adam', text: 'I drink a glass before every meal, an easy way to add a litre.', at: ago(0, 18) },
            ],
        },
        {
            key: 'spam', who: 'rami', where: challenge.hydration, at: ago(2, 6), hidden: hideSpamAt,
            text: 'Get 3 months of Ultimate for $5 at fitdeals-promo.example. DM me for the code!!!',
        },
        {
            key: 'glass', who: 'youssef', where: challenge.hydration, at: ago(0, 6),
            text: 'نصيحة لمن بدأ اليوم: كوب ماء قبل كل وجبة يوصلك لنصف الهدف بدون مجهود.',
            reactions: [['amira', 'muscle'], ['nour', 'like'], ['adam', 'like']],
            comments: [{ who: 'maya', text: 'Great tip! Trying it today.', at: ago(0, 3) }],
        },
        {
            key: 'day20', who: 'lucas', where: challenge.muscle, at: ago(1, 4), image: ctx.media['muscle_burn_challenge.png'],
            text: 'Day 20 done. Legs are on fire, but the plank is finally at 2 minutes 💪',
            reactions: [['youssef', 'muscle'], ['amira', 'fire'], ['nour', 'clap']],
            comments: [
                { who: 'youssef', text: "Respect! I'm on day 12 and the plank still kills me.", at: ago(1, 2) },
                { who: 'amira', text: 'That plank progress is amazing 🔥', at: ago(1) },
            ],
        },
        {
            key: 'day12', who: 'youssef', where: challenge.muscle, at: ago(0, 20),
            text: 'اليوم ١٢: تمرين الضغط بالدمبل صار أسهل بكثير. زدت الوزن إلى ١٧٫٥ كغ.',
            reactions: [['lucas', 'fire']],
            comments: [{ who: 'lucas', text: 'Keep going, the second half is where it clicks.', at: ago(0, 18) }],
        },
        {
            key: 'sore', who: 'nour', where: challenge.muscle, at: ago(0, 5),
            text: 'أول أسبوع صعب جداً. هل الألم بعد السكوات طبيعي؟',
            reactions: [['amira', 'like']],
            comments: [
                { who: 'amira', text: 'طبيعي في البداية. اهتمي بالإحماء وخذي يوم راحة إذا احتجتِ.', at: ago(0, 4) },
                { who: 'lucas', text: "If a few squats hurt this much, maybe this challenge isn't for you.", at: ago(0, 3) },
            ],
        },
        {
            key: 'supps', who: 'daniel', where: challenge.muscle, at: ago(0, 8),
            text: 'Free supplements for everyone who signs up through my link: supp-deals.example/ref=daniel 💊',
        },
        {
            key: 'core5', who: 'amira', where: challenge.core, at: ago(1, 6),
            text: "Core day 5 ✅ Coach Karim's hollow holds are brutal, but I can feel the difference.",
            reactions: [['lucas', 'fire']],
            comments: [{ who: 'karim', text: 'Proud of you! Tomorrow we add ten seconds.', at: ago(1, 3) }],
        },
        {
            key: 'week1', who: 'lucas', where: challenge.core, at: ago(3),
            text: 'Week 1 of Core Strength 21 done. Down 1.5 kg and my back pain is gone.',
            reactions: [['amira', 'clap'], ['youssef', 'muscle']],
        },
    ];

    const postId: Record<string, Id> = {};
    const postDocs: any[] = [];
    const commentDocs: any[] = [];
    const reactionDocs: any[] = [];
    const notificationDocs: any[] = [];
    const commentId: Record<string, Id> = {};
    const isRead = (at: Date) => now.getTime() - at.getTime() > DAY;
    const emoji = { like: '❤️', fire: '🔥', clap: '👏', muscle: '💪' } as const;

    for (const p of posts) {
        const pid = new Types.ObjectId();
        postId[p.key] = pid;
        const comments = p.comments ?? [];
        const reactions = p.reactions ?? [];
        postDocs.push({
            _id: pid,
            challengeId: p.where,
            userId: id[p.who],
            content: p.text,
            ...(p.image ? { image: p.image } : {}),
            reactionsCount: reactions.length,
            commentsCount: comments.filter((c) => !c.hidden).length,
            hiddenAt: p.hidden ?? null,
            ...(p.hidden ? { hiddenBy: id.admin } : {}),
            createdAt: p.at,
            updatedAt: p.hidden ?? p.at,
        });
        const meta = { postId: String(pid), challengeId: String(p.where) };

        comments.forEach((c) => {
            const cid = new Types.ObjectId();
            commentId[`${p.key}:${c.who}`] = cid;
            commentDocs.push({
                _id: cid,
                postId: pid,
                userId: id[c.who],
                content: c.text,
                hiddenAt: c.hidden ?? null,
                ...(c.hidden ? { hiddenBy: id.admin } : {}),
                createdAt: c.at,
                updatedAt: c.hidden ?? c.at,
            });
            if (c.who !== p.who) {
                const snippet = c.text.length > 40 ? `${c.text.substring(0, 40)}...` : c.text;
                notificationDocs.push({
                    recipientId: id[p.who],
                    actorId: id[c.who],
                    type: 'post_comment',
                    title: 'تعليق جديد على منشورك!',
                    body: `${person[c.who].first}: "${snippet}"`,
                    isRead: isRead(c.at),
                    metadata: { ...meta, commentSnippet: snippet },
                    createdAt: c.at,
                    updatedAt: c.at,
                });
            }
        });

        reactions.forEach(([who, type], i) => {
            const at = new Date(Math.min(now.getTime(), p.at.getTime() + (i + 1) * 47 * MINUTE));
            reactionDocs.push({ postId: pid, userId: id[who], reactionType: type, createdAt: at, updatedAt: at });
            notificationDocs.push({
                recipientId: id[p.who],
                actorId: id[who],
                type: 'post_reaction',
                title: 'تفاعل جديد على منشورك!',
                body: `${person[who].first} تفاعل مع منشورك بـ ${emoji[type]}`,
                isRead: isRead(at),
                metadata: { ...meta, reactionType: type },
                createdAt: at,
                updatedAt: at,
            });
        });
    }
    await Post.insertMany(postDocs);
    await Comment.insertMany(commentDocs);
    await Reaction.insertMany(reactionDocs);

    /* Reports: some waiting, some handled */

    const postSpec = Object.fromEntries(posts.map((p) => [p.key, p])) as Record<string, PostSpec>;
    const report = (
        target: { post: string; commentBy?: string },
        reporter: string,
        reason: 'spam' | 'harassment' | 'hate' | 'inappropriate' | 'other',
        at: Date,
        note?: string,
        outcome?: { status: 'actioned' | 'dismissed'; at: Date },
    ) => {
        const p = postSpec[target.post];
        const comment = target.commentBy ? p.comments!.find((c) => c.who === target.commentBy)! : null;
        return {
            targetType: comment ? 'comment' : 'post',
            targetId: comment ? commentId[`${target.post}:${target.commentBy}`] : postId[target.post],
            postId: postId[target.post],
            challengeId: p.where,
            authorId: id[comment ? comment.who : p.who],
            reporterId: id[reporter],
            reason,
            ...(note ? { note } : {}),
            excerpt: excerpt(comment ? comment.text : p.text, 280),
            status: outcome?.status ?? 'open',
            ...(outcome?.status === 'actioned' ? { action: 'hidden' } : {}),
            ...(outcome ? { resolvedBy: id.admin, resolvedAt: outcome.at } : {}),
            createdAt: at,
            updatedAt: outcome?.at ?? at,
        };
    };
    const hidden = { status: 'actioned' as const, at: hideSpamAt };
    const keptAt = ago(0, 20);
    await Report.insertMany([
        // Waiting
        report({ post: 'supps' }, 'youssef', 'spam', ago(0, 7, 30)),
        report({ post: 'supps' }, 'lucas', 'spam', ago(0, 7), 'Same link in three challenges.'),
        report({ post: 'supps' }, 'nour', 'inappropriate', ago(0, 6)),
        report({ post: 'sore', commentBy: 'lucas' }, 'nour', 'harassment', ago(0, 2, 40), "He keeps mocking beginners in this challenge."),
        report({ post: 'glass' }, 'maya', 'other', ago(0, 2), 'Is this medical advice?'),
        // Handled: hidden
        report({ post: 'spam' }, 'amira', 'spam', ago(2, 5), 'Same message in the comments too.', hidden),
        report({ post: 'spam' }, 'emma', 'spam', ago(2, 4), undefined, hidden),
        report({ post: 'spam' }, 'adam', 'spam', ago(2, 3), undefined, hidden),
        report({ post: 'week', commentBy: 'rami' }, 'amira', 'spam', ago(2, 3), undefined, hidden),
        // Handled: kept
        report({ post: 'tips' }, 'rami', 'other', ago(0, 23), 'Questions like this are spam.', { status: 'dismissed', at: keptAt }),
    ]);

    /* Subscriptions and payment events */

    let eventNo = 0;
    const paymentEvents: any[] = [];
    const event = (e: Record<string, unknown>) => {
        eventNo += 1;
        const at = e.occurredAt as Date;
        paymentEvents.push({ gateway: 'stripe', eventId: `evt_demo_${String(eventNo).padStart(3, '0')}`, outcome: 'applied', currency: 'usd', ...e, createdAt: at, updatedAt: at });
    };
    const subscriptionDocs: any[] = [];
    for (const s of PLANS) {
        const who = id[s.who];
        if (s.freeDays !== undefined) {
            subscriptionDocs.push({
                userId: who,
                gateway: 'complimentary',
                tier: s.tier,
                status: 'active',
                cancelAtPeriodEnd: false,
                currentPeriodStart: ago(s.started),
                currentPeriodEnd: utcDay(ahead(s.freeDays)),
                createdAt: ago(s.started),
                updatedAt: ago(s.started),
            });
            continue;
        }
        const ids = {
            gatewayCustomerId: `cus_demo_${s.who}`,
            gatewaySubscriptionId: `sub_demo_${s.who}`,
            gatewayPriceId: `price_demo_${s.tier}`,
            stripeCustomerId: `cus_demo_${s.who}`,
            stripeSubscriptionId: `sub_demo_${s.who}`,
            stripePriceId: `price_demo_${s.tier}`,
        };
        const periodStart = s.periodStarted !== undefined ? ago(s.periodStarted) : undefined;
        const periodEnd = periodStart ? new Date(periodStart.getTime() + (s.periodDays ?? 30) * DAY) : undefined;
        const base = { userId: who, customerId: ids.gatewayCustomerId, subscriptionId: ids.gatewaySubscriptionId, tier: s.tier };
        const paid = (daysAgo: number, first: boolean) =>
            event({
                ...base,
                type: 'invoice.payment_succeeded',
                kind: 'payment_succeeded',
                status: s.status === 'trialing' ? 'trialing' : 'active',
                amount: s.status === 'trialing' ? 0 : PRICE_CENTS[s.tier],
                billingReason: first ? 'subscription_create' : 'subscription_cycle',
                occurredAt: ago(daysAgo),
            });

        let updatedAt = periodStart ?? ago(s.started);
        if (s.status === 'incomplete') {
            event({
                ...base,
                type: 'invoice.payment_failed',
                kind: 'payment_failed',
                status: 'incomplete',
                amount: PRICE_CENTS[s.tier],
                billingReason: 'subscription_create',
                failureMessage: 'Your card was declined.',
                attemptCount: 1,
                reason: 'checkout_failed',
                note: 'The first payment at checkout failed; the member has not started this plan.',
                occurredAt: ago(s.started),
            });
            updatedAt = ago(s.started);
        } else {
            // A payment at sign-up and one every 30 days after it, up to the current period
            // (whose renewal failed, for a member behind on payments).
            const lastCharge = s.status === 'past_due' ? s.periodStarted! + 1 : s.periodStarted ?? s.started;
            for (let d = s.started; d >= lastCharge; d -= 30) paid(d, d === s.started);
        }
        if (s.status === 'past_due') {
            event({ ...base, type: 'invoice.payment_failed', kind: 'payment_failed', status: 'past_due', amount: PRICE_CENTS[s.tier], billingReason: 'subscription_cycle',
                failureMessage: 'Your card was declined.', attemptCount: 1, nextAttemptAt: ahead(1), occurredAt: ago(2) });
            event({ ...base, type: 'customer.subscription.updated', kind: 'subscription_updated', status: 'past_due', occurredAt: ago(1, 23, 59) });
            event({ ...base, type: 'invoice.payment_failed', kind: 'payment_failed', status: 'past_due', amount: PRICE_CENTS[s.tier], billingReason: 'subscription_cycle',
                failureMessage: 'Your card has insufficient funds.', attemptCount: 2, nextAttemptAt: ahead(3), occurredAt: ago(0, 9) });
            updatedAt = ago(0, 9);
        }
        if (s.cancelAtPeriodEnd) {
            event({ ...base, type: 'customer.subscription.updated', kind: 'subscription_updated', status: 'active', note: 'Cancels at the end of the period.', occurredAt: ago(0, 23, 58) });
            updatedAt = ago(1);
        }
        let canceledAt: Date | undefined;
        if (s.status === 'canceled') {
            canceledAt = periodEnd!;
            event({ ...base, type: 'customer.subscription.deleted', kind: 'subscription_canceled', status: 'canceled', occurredAt: canceledAt });
            updatedAt = canceledAt;
        }
        subscriptionDocs.push({
            userId: who,
            gateway: 'stripe',
            ...ids,
            tier: s.tier,
            status: s.status,
            ...(periodStart ? { currentPeriodStart: periodStart, currentPeriodEnd: periodEnd } : {}),
            cancelAtPeriodEnd: Boolean(s.cancelAtPeriodEnd),
            createdAt: ago(s.started),
            updatedAt,
        });
    }
    // An event from Stripe that matched no FitVibe account.
    event({
        type: 'customer.subscription.updated',
        kind: 'subscription_updated',
        customerId: 'cus_demo_unknown',
        subscriptionId: 'sub_demo_unknown',
        tier: 'professional',
        status: 'active',
        outcome: 'ignored',
        reason: 'no_account',
        note: 'No FitVibe account is linked to this subscription.',
        occurredAt: ago(12),
    });
    await Subscription.insertMany(subscriptionDocs);
    await PaymentEvent.insertMany(paymentEvents);

    /* Messages sent by the admin, and the announcements members received */

    const activeAt = (p: Person, at: Date) => ago(p.joined).getTime() < at.getTime() && !(p.suspended && at.getTime() > ago(2).getTime());
    const broadcastSpecs = [
        {
            at: ago(9),
            audience: { accountType: 'all', tiers: [] as string[], language: 'all' },
            messages: {
                en: { title: 'New: Core Strength 21', body: "Coach Karim's 21-day core challenge is open: short daily sessions and one habit a day. Ultimate members can join from the Challenges tab." },
                ar: { title: 'جديد: تحدي قوة الجذع ٢١', body: 'تحدي الجذع مع المدرب كريم مفتوح الآن: جلسات قصيرة يومياً وعادة واحدة كل يوم. يمكن لأعضاء الباقة المتكاملة الانضمام من تبويب التحديات.' },
            },
            who: (p: Person, at: Date) => activeAt(p, at) && (p.type === 'client' || (p.type === 'coach' && p.approval === 'approved')),
            phones: { withDevice: 3, pushed: 2, failed: 1, staleDevices: 1 },
        },
        {
            at: ago(3),
            audience: { accountType: 'client', tiers: ['ultimate'], language: 'ar' },
            messages: { ar: { title: 'جلسة أسئلة مع المدرب كريم', body: 'أعضاء الباقة المتكاملة: جلسة أسئلة وأجوبة مباشرة مع المدرب كريم يوم الجمعة الساعة ٨ مساءً.' } },
            who: (p: Person, at: Date) => activeAt(p, at) && p.type === 'client' && p.lang === 'ar' && accountPlan(p.key).tier === 'ultimate' && (planOf(p.key)?.started ?? 0) > 3,
            phones: { withDevice: 0, pushed: 0, failed: 0, staleDevices: 0 },
        },
        {
            at: ago(1),
            audience: { accountType: 'coach', tiers: [] as string[], language: 'all' },
            messages: { en: { title: 'See who joined your challenges', body: 'Open one of your challenges and choose Participants to see who joined and how far they got.' } },
            who: (p: Person, at: Date) => activeAt(p, at) && p.type === 'coach' && p.approval === 'approved',
            phones: { withDevice: 0, pushed: 0, failed: 0, staleDevices: 0 },
        },
    ];
    const broadcastDocs: any[] = [];
    const sentMessages: Array<{ _id: Id; at: Date; title: string; recipients: number }> = [];
    for (const b of broadcastSpecs) {
        const bid = new Types.ObjectId();
        const recipients = PEOPLE.filter((p) => b.who(p, b.at));
        const fingerprint = crypto.createHash('sha1').update(JSON.stringify({ audience: b.audience, messages: b.messages })).digest('hex');
        broadcastDocs.push({
            _id: bid,
            messages: b.messages,
            audience: b.audience,
            status: 'sent',
            expected: recipients.length,
            counts: { recipients: recipients.length, ...b.phones },
            sentBy: id.admin,
            fingerprint,
            finishedAt: new Date(b.at.getTime() + 4000),
            createdAt: b.at,
            updatedAt: new Date(b.at.getTime() + 4000),
        });
        const messages = b.messages as Partial<Record<Lang, { title: string; body: string }>>;
        for (const p of recipients) {
            const text = (messages[p.lang] ?? messages[p.lang === 'en' ? 'ar' : 'en'])!;
            notificationDocs.push({
                recipientId: id[p.key],
                type: 'announcement',
                title: text.title,
                body: text.body,
                isRead: isRead(b.at) && p.key !== 'emma',
                metadata: { broadcastId: String(bid) },
                createdAt: b.at,
                updatedAt: b.at,
            });
        }
        sentMessages.push({ _id: bid, at: b.at, title: (messages.en ?? messages.ar)!.title, recipients: recipients.length });
    }
    await Broadcast.insertMany(broadcastDocs);
    await Notification.insertMany(notificationDocs);

    /* What the admin did, as the audit trail records it */

    const userEntry = (action: string, who: string, at: Date, changes: Record<string, { from: unknown; to: unknown }>) => ({
        actorId: id.admin,
        action,
        targetType: 'user',
        targetId: id[who],
        targetLabel: name(who),
        changes,
        createdAt: at,
    });
    const contentEntry = (action: string, kind: 'post' | 'comment', key: string, author: string, text: string, at: Date, changes?: Record<string, { from: unknown; to: unknown }>) => ({
        actorId: id.admin,
        action,
        targetType: kind,
        targetId: kind === 'post' ? postId[key] : commentId[key],
        targetLabel: excerpt(text, 80),
        relatedUserId: id[author],
        ...(changes ? { changes } : {}),
        createdAt: at,
    });
    const nour = PLANS.find((s) => s.who === 'nour')!;
    const lucas = PLANS.find((s) => s.who === 'lucas')!;
    await AuditLog.insertMany([
        userEntry('coach.approved', 'karim', ago(98), { coachApproval: { from: 'pending', to: 'approved' } }),
        userEntry('coach.approved', 'sofia', ago(73), { coachApproval: { from: 'pending', to: 'approved' } }),
        userEntry('user.coach_assigned', 'amira', ago(60), { assignedCoach: { from: null, to: name('karim') } }),
        userEntry('user.coach_assigned', 'lucas', ago(50), { assignedCoach: { from: null, to: name('karim') } }),
        userEntry('user.coach_assigned', 'emma', ago(40), { assignedCoach: { from: null, to: name('sofia') } }),
        userEntry('user.created', 'walid', ago(15), { account_type: { from: null, to: 'client' } }),
        userEntry('coach.rejected', 'hana', ago(10), { coachApproval: { from: 'pending', to: 'rejected' } }),
        userEntry('subscription.free_access_given', 'nour', ago(nour.started), {
            tier: { from: 'standard', to: 'ultimate' },
            endsAt: { from: null, to: utcDay(ahead(nour.freeDays!)) },
        }),
        contentEntry('community.post_hidden', 'post', 'spam', 'rami', postSpec.spam.text, hideSpamAt),
        contentEntry('community.comment_hidden', 'comment', 'week:rami', 'rami', postSpec.week.comments!.find((c) => c.who === 'rami')!.text, hideSpamAt),
        userEntry('user.suspended', 'rami', ago(2), { accountStatus: { from: 'active', to: 'suspended' } }),
        userEntry('subscription.cancel_scheduled', 'lucas', ago(1), {
            endsAt: { from: null, to: new Date(ago(lucas.periodStarted!).getTime() + 30 * DAY) },
        }),
        contentEntry('community.reports_dismissed', 'post', 'tips', 'emma', postSpec.tips.text, keptAt, { reports: { from: 1, to: 0 } }),
        ...sentMessages.map((m) => ({
            actorId: id.admin,
            action: 'notification.broadcast_sent',
            targetType: 'broadcast',
            targetId: m._id,
            targetLabel: m.title,
            changes: { recipients: { from: null, to: m.recipients } },
            createdAt: m.at,
        })),
    ]);

    /* Website: contact form messages and newsletter sign-ups from visitors */

    const visitor = (local: string) => `${local}@${DEMO_EMAIL_DOMAIN}`;
    const contactSpec: Array<{ name: string; local: string; subject: string; message: string; language: 'en' | 'ar'; status: 'new' | 'read' | 'archived'; at: Date }> = [
        {
            name: 'Claire Dubois',
            local: 'claire.dubois',
            subject: 'Team plan for our office',
            message:
                'Hello, we are a team of 40 at a design studio and would like to offer FitVibe to everyone. Do you have company pricing, and can one person manage the accounts?',
            language: 'en',
            status: 'new',
            at: ago(0, 2),
        },
        {
            name: 'خديجة بن عمار',
            local: 'khadija.benamar',
            subject: 'خطة وجبات لشهر رمضان',
            message: 'السلام عليكم، هل توجد خطة وجبات خاصة بشهر رمضان بين الإفطار والسحور؟ وهل يمكن تعديل مواعيد التذكير؟',
            language: 'ar',
            status: 'new',
            at: ago(0, 7),
        },
        {
            name: 'Mehdi Larbi',
            local: 'mehdi.larbi',
            subject: 'Joining as a nutritionist',
            message:
                'I am a certified sports nutritionist with six years of practice. How do I apply to coach on FitVibe, and what do you need from me?',
            language: 'en',
            status: 'new',
            at: ago(1, 4),
        },
        {
            name: 'Tom Becker',
            local: 'tom.becker',
            subject: 'Feedback after three months',
            message:
                'Long message on purpose. I have used the app every morning for three months. The workout plans are great and the water reminders actually work. Two things would help: a way to swap one exercise in a plan when the gym machine is taken, and a weekly summary of what I finished. I would also love to see how many points I need to reach the next place in a challenge. Thanks for building this, it has changed my routine.',
            language: 'en',
            status: 'new',
            at: ago(2, 3),
        },
        {
            name: 'Lina Farouk',
            local: 'lina.farouk',
            subject: 'Cannot sign in after changing my password',
            message: 'I changed my password yesterday and now the app says my details are wrong. I use the same email as before.',
            language: 'en',
            status: 'read',
            at: ago(3, 5),
        },
        {
            name: 'سليم حداد',
            local: 'salim.haddad',
            subject: 'ملاحظات على الوجبات',
            message: 'الوجبات ممتازة لكن بعض المكونات غير متوفرة عندنا. هل يمكن إضافة بدائل لكل وجبة؟',
            language: 'ar',
            status: 'read',
            at: ago(6, 1),
        },
        {
            name: 'Paolo Rossi',
            local: 'paolo.rossi',
            subject: 'Partnership with our gym',
            message: 'We run two gyms in the city and would like to recommend FitVibe to our members. Is there a partner programme?',
            language: 'en',
            status: 'archived',
            at: ago(12, 6),
        },
        {
            name: 'Aya Nakamura',
            local: 'aya.nakamura',
            subject: 'Charged twice this month',
            message: 'My card shows two payments for the Ultimate plan this month. Can you check and refund one of them?',
            language: 'en',
            status: 'archived',
            at: ago(20, 2),
        },
    ];
    const contactDocs = await ContactMessage.insertMany(
        contactSpec.map((m) => ({
            name: m.name,
            email: visitor(m.local),
            subject: m.subject,
            message: m.message,
            language: m.language,
            status: m.status,
            ...(m.status !== 'new' ? { readAt: new Date(m.at.getTime() + 3 * HOUR) } : {}),
            createdAt: m.at,
            updatedAt: m.at,
        })),
    );

    // Sign-ups spread over the last twelve weeks, a few more each week, so the list and its growth look real.
    const readers = [
        'julia.weber', 'karim.mansour', 'sophie.martin', 'yasmine.ali', 'noah.fischer', 'leila.bouzid', 'ethan.clark', 'rania.saad',
        'marco.bianchi', 'salma.idrissi', 'oliver.hughes', 'hiba.zerrouki', 'lea.girard', 'anas.belkacem', 'chloe.petit', 'mariam.nasser',
        'felix.wagner', 'dina.khoury', 'hugo.lambert', 'zineb.amrani', 'nina.kovac', 'bilal.cherif', 'eva.novak', 'fares.taleb',
    ];
    const subscriberDocs = await NewsletterSubscriber.insertMany(
        readers.map((local, i) => {
            const days = Math.round(((readers.length - 1 - i) / (readers.length - 1)) * 80) + (i % 3);
            const subscribedAt = ago(days, (i * 5) % 24);
            const unsubscribed = i === 3 || i === 9 || i === 15;
            return {
                email: visitor(local),
                language: i % 3 === 1 ? 'ar' : 'en',
                status: unsubscribed ? 'unsubscribed' : 'subscribed',
                subscribedAt,
                ...(unsubscribed ? { unsubscribedAt: new Date(subscribedAt.getTime() + 9 * DAY) } : {}),
                createdAt: subscribedAt,
                updatedAt: subscribedAt,
            };
        }),
    );
    const leaver = subscriberDocs[3];
    const mask = (email: string) => `${email.slice(0, 1)}•••@${email.split('@')[1]}`;
    await AuditLog.insertMany([
        {
            actorId: id.admin,
            action: 'website.subscriber_unsubscribed',
            targetType: 'subscriber',
            targetId: leaver._id,
            targetLabel: mask(leaver.email),
            createdAt: leaver.unsubscribedAt,
        },
        {
            actorId: id.admin,
            action: 'website.subscribers_exported',
            targetType: 'subscriber',
            targetLabel: `${subscriberDocs.filter((d) => d.status === 'subscribed').length} subscribers`,
            createdAt: ago(4, 2),
        },
    ]);

    /* Blog articles and testimonials for the website, with photos uploaded like the base seed's media */

    const demoMediaDir = path.join(__dirname, 'assets_media', 'demo');
    const demoImage = async (name: string): Promise<string> => {
        const key = `demo/${name}`;
        try {
            return await uploadFile(key, fs.readFileSync(path.join(demoMediaDir, name)), name.endsWith('.png') ? 'image/png' : 'image/jpeg');
        } catch {
            return getObjectUrl(key);
        }
    };
    const words = (body: string) => Math.max(1, Math.ceil(body.split(/\s+/).filter(Boolean).length / 200));
    const slug = (title: string, _id: Id) =>
        `${title.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 70).replace(/-+$/, '')}-${String(_id).slice(-6)}`;

    interface ArticleSpec {
        who: string;
        title: string;
        topic: 'training' | 'nutrition';
        language: Lang;
        cover: string;
        excerpt?: string;
        body: string;
        created: number;
        /** Days since it was first published. */
        published?: number;
        /** Days since it was archived. */
        archived?: number;
    }
    const articleSpec: ArticleSpec[] = [
        {
            who: 'sofia', title: 'Five warm-up moves before heavy lifts', topic: 'training', language: 'en', cover: 'article-pushups.jpg', created: 54, published: 52,
            excerpt: 'Ten minutes is enough to get your joints moving and your muscles ready. Here is the routine I give every member before a heavy session.',
            body: `Cold muscles and stiff joints are the most common reason a heavy set feels wrong. A short warm-up raises your body temperature, wakes up the muscles you are about to load and lets you check how your body feels today.

## The routine

Do each move for about a minute, then go straight into your first light set.

1. **Brisk walk or easy bike.** Two or three minutes, just enough to breathe a little faster.
2. **Leg swings.** Front to back, then side to side, holding a wall for balance.
3. **Hip circles.** Big slow circles with each knee, ten each way.
4. **Arm circles and band pull-aparts.** Small circles first, then bigger. A light band makes the shoulders work.
5. **Bodyweight squats.** Ten slow reps, pausing at the bottom.

## Then ramp up

Your warm-up is not over when the routine ends. Start your first exercise with an empty bar or a very light weight, and add weight over two or three sets until you reach your working weight.

## Signs you are ready

- Your breathing is a little faster, but you can still talk.
- The movement feels smooth through the full range.
- Nothing pinches or feels sharp.

If something hurts during the warm-up, skip that exercise today and tell your coach in the app.`,
        },
        {
            who: 'karim', title: 'أيام راحة تعيد لك طاقتك فعلًا', topic: 'training', language: 'ar', cover: 'article-recovery.jpg', created: 40, published: 38,
            excerpt: 'الراحة جزء من التدريب وليست استراحة منه. إليك كيف تجعل يوم الراحة يعمل لصالحك.',
            body: `يتطوّر جسمك في الساعات التي تلي التمرين، لا أثناءه. لهذا فإن يوم الراحة الجيد لا يقل أهمية عن حصة تدريب قوية.

## ماذا تفعل في يوم الراحة

- **تحرّك بخفة.** المشي من عشرين إلى ثلاثين دقيقة يحرّك الدم ويخفف التيبّس.
- **تمارين الإطالة.** عشر دقائق للوركين والظهر والكتفين تكفي.
- **اشرب الماء بانتظام.** تابع كمية الماء في التطبيق حتى في أيام الراحة.

## النوم أولًا

النوم أقوى وسيلة للتعافي. حاول أن تنام من سبع إلى تسع ساعات، وأن تنام وتستيقظ في الأوقات نفسها كل يوم.

## علامات تحتاج فيها إلى راحة إضافية

1. ألم في العضلات يستمر أكثر من ثلاثة أيام.
2. تراجع في أدائك رغم أنك تتدرّب بانتظام.
3. صعوبة في النوم أو شعور دائم بالتعب.

إذا لاحظت هذه العلامات، خفّف شدة تدريبك لأسبوع واحد وأخبر مدربك عبر التطبيق.`,
        },
        {
            who: 'admin', title: 'How much water do you need on training days?', topic: 'nutrition', language: 'en', cover: 'article-water.jpg', created: 31, published: 30,
            excerpt: 'There is no single number for everyone. Start from your body weight, add what you lose in training, and let FitVibe remind you.',
            body: `Water helps you control your body temperature, keeps your joints moving and carries nutrients to your muscles. Even a small drop in hydration can make a workout feel harder than it should.

## A simple starting point

A common rule of thumb is **about 30 to 35 ml of water for each kilogram of body weight** a day. Someone who weighs 70 kg would aim for roughly 2.1 to 2.5 litres.

## Add what you lose in training

- Drink a glass of water in the hour before you train.
- Sip during your session, especially when it is hot or you sweat a lot.
- After training, keep drinking until your urine is pale yellow again.

## Let the app do the remembering

Set your daily goal and cup size in FitVibe's water settings. The app reminds you during the day and shows how close you are to your goal.

## When to ask for advice

If you have a heart or kidney condition, or a doctor has told you to limit fluids, follow their advice instead of these numbers.`,
        },
        {
            who: 'sofia', title: 'Plan a week of meals in one hour', topic: 'nutrition', language: 'en', cover: 'article-mealprep.jpg', created: 23, published: 21,
            excerpt: 'One hour on Sunday saves you from deciding what to eat seven times a week. Here is the method I use with my members.',
            body: `Most people do not eat badly because they lack knowledge. They eat badly because they are hungry and nothing is ready. A short weekly plan fixes that.

## Step 1: Pick your base meals (15 minutes)

Choose two breakfasts, three lunches and three dinners you enjoy. Repeating meals is fine; it makes shopping easier.

## Step 2: Check the balance (10 minutes)

For each meal, look for three things:

- a source of protein, such as eggs, chicken, fish, lentils or yoghurt;
- vegetables or fruit, ideally half the plate;
- a slow-burning carbohydrate, such as oats, rice, potatoes or whole-grain bread.

## Step 3: Write one shopping list (10 minutes)

Group the list by aisle so the trip takes less time.

## Step 4: Plan two cooking evenings (25 minutes)

Decide which two evenings you will batch-cook. Cook grains and proteins in bulk and keep them in clear containers in the fridge.

**Tip:** the meal plans in FitVibe already list ingredients and calories. Use them as a starting point and swap the meals you do not like.`,
        },
        {
            who: 'karim', title: 'توقيت البروتين بلا خرافات', topic: 'nutrition', language: 'ar', cover: 'article-salmon.jpg', created: 13, published: 12,
            excerpt: 'هل يجب أن تتناول البروتين خلال ثلاثين دقيقة بعد التمرين؟ ما يهم أكثر هو مجموع ما تأكله خلال اليوم.',
            body: `تسمع كثيرًا عن «النافذة الذهبية» بعد التمرين، وأن عليك تناول البروتين فورًا وإلا ضاع مجهودك. الحقيقة أبسط من ذلك.

## المجموع اليومي أهم من التوقيت

ما يبني العضلات هو كمية البروتين التي تتناولها خلال اليوم كله. يحتاج معظم من يتدرّبون بانتظام إلى ما بين **1.2 و1.6 غرام لكل كيلوغرام من وزن الجسم** يوميًا.

## وزّعه على وجباتك

بدل وجبة واحدة كبيرة، قسّم البروتين على ثلاث أو أربع وجبات:

1. بيض أو لبن في الفطور.
2. دجاج أو سمك أو عدس في الغداء.
3. وجبة خفيفة مثل الزبادي أو حفنة من المكسرات.
4. مصدر بروتين في العشاء.

## وماذا عن ما بعد التمرين؟

وجبة فيها بروتين خلال ساعتين بعد التمرين فكرة جيدة، لكنها ليست سباقًا مع الوقت. إذا تدرّبت بعد الغداء مباشرة، فقد تناولت حاجتك بالفعل.

إذا كانت لديك مشكلة صحية في الكلى، استشر طبيبك قبل زيادة البروتين.`,
        },
        {
            who: 'sofia', title: 'A 20-minute session for busy days', topic: 'training', language: 'en', cover: 'article-ropes.jpg', created: 6, published: 5,
            excerpt: 'No time for a full workout? This interval session fits in twenty minutes and needs a rope, or nothing at all.',
            body: `Short sessions count. Twenty focused minutes beat an hour you keep putting off.

## How it works

Work hard for 30 seconds, then rest for 30 seconds. Do the five moves in order, rest for one minute, and repeat the circuit three times.

1. **Battle ropes or fast arm swings.** Keep your knees soft and your back straight.
2. **Squat jumps.** Land softly; swap them for bodyweight squats if your knees complain.
3. **Mountain climbers.** Hands under your shoulders, drive the knees forward.
4. **Push-ups.** Use a bench or your knees to keep good form.
5. **High knees.** Stay on the balls of your feet.

## Warm up and cool down

Spend three minutes warming up before the first round, and three minutes walking and stretching at the end.

## How hard should it feel?

On a scale of one to ten, aim for seven or eight during the work intervals. You should be breathing hard but still in control of every rep.

Log the session in FitVibe so it counts towards your weekly goal.`,
        },
        {
            who: 'karim', title: 'كيف تبدأ بالأوزان الحرة', topic: 'training', language: 'ar', cover: 'article-dumbbells.jpg', created: 2,
            body: `## لماذا الأوزان الحرة؟

تعمل الأوزان الحرة على عضلات التوازن أكثر من الأجهزة.

(مسودة: أكمل قسمَي اختيار الوزن الأول والتقنية الصحيحة.)`,
        },
        {
            who: 'admin', title: 'Eat the rainbow: more vegetables in every meal', topic: 'nutrition', language: 'en', cover: 'article-vegetables.jpg', created: 78, published: 75, archived: 20,
            excerpt: 'Colourful plates are an easy way to get more fibre, vitamins and minerals. Four habits make it automatic.',
            body: `Different colours in vegetables and fruit usually mean different nutrients. You do not need to count them; you just need variety.

## Four easy habits

- **Add one vegetable to breakfast.** Tomatoes, spinach or peppers work well with eggs.
- **Fill half your plate with vegetables** at lunch and dinner.
- **Keep washed fruit in sight**, on the table or at the front of the fridge.
- **Buy frozen vegetables.** They keep for months and are just as useful as fresh ones.

## A colour check for your week

Try to eat something from each group every few days: red (tomatoes, peppers), orange (carrots, pumpkin), green (broccoli, spinach), purple (aubergine, red cabbage) and white (onions, cauliflower).

Small changes add up. Pick one habit this week and add another next week.`,
        },
    ];
    const covers = Object.fromEntries(
        await Promise.all([...new Set(articleSpec.map((a) => a.cover))].map(async (name) => [name, await demoImage(name)] as const)),
    );
    const articleDocs = await Article.insertMany(
        articleSpec.map((a) => {
            const _id = new Types.ObjectId();
            const updated = ago(a.archived ?? a.published ?? a.created);
            return {
                _id,
                title: a.title,
                slug: slug(a.title, _id),
                ...(a.excerpt ? { excerpt: a.excerpt } : {}),
                body: a.body,
                coverImage: covers[a.cover],
                readingMinutes: words(a.body),
                topic: a.topic,
                language: a.language,
                isPublished: a.published !== undefined && a.archived === undefined,
                ...(a.published !== undefined ? { publishedAt: ago(a.published, 3) } : {}),
                ...(a.archived !== undefined ? { archivedAt: ago(a.archived, 1) } : {}),
                createdBy: id[a.who],
                createdAt: ago(a.created, 5),
                updatedAt: updated,
            };
        }),
    );

    const faces = await Promise.all(['testimonial-1.jpg', 'testimonial-2.jpg', 'testimonial-3.jpg'].map(demoImage));
    const testimonialSpec = [
        {
            name: 'Lucas Moreau', detail: 'Member for 3 months · Muscle Burn challenge', language: 'en' as Lang, avatar: faces[0], consent: true, isPublished: true, at: 26,
            quote: 'I had tried to lose weight on my own for years. The daily plans took the guesswork out of it, and the challenge kept me going on the days I wanted to skip. I am 8 kg lighter and I actually enjoy training now.',
        },
        {
            name: 'Amira Khelifi', detail: 'عضوة منذ شهرين · خطة إنقاص الوزن', language: 'ar' as Lang, consent: true, isPublished: true, at: 19,
            quote: 'تذكيرات الماء والوجبات غيّرت يومي بالكامل. أصبحت ألتزم بخطتي دون أن أفكّر فيها، ومدربي يتابع تقدّمي كل أسبوع.',
        },
        {
            name: 'Youssef Amrani', detail: 'تحدي حرق العضلات', language: 'ar' as Lang, avatar: faces[1], consent: true, isPublished: true, at: 11,
            quote: 'أحببت روح المنافسة في التحديات. رؤية ترتيبي يتحسّن كل يوم دفعتني إلى ألّا أفوّت أي تمرين.',
        },
        {
            name: 'Daniel Okafor', detail: 'Member since September', language: 'en' as Lang, avatar: faces[2], consent: false, isPublished: false, at: 3,
            quote: 'The workout videos are short and clear, which is exactly what I need before work.',
        },
    ];
    const testimonialDocs = await Testimonial.insertMany(
        testimonialSpec.map(({ at, ...t }, order) => ({ ...t, order, createdBy: id.admin, createdAt: ago(at, 2), updatedAt: ago(at, 2) })),
    );

    /* Coach profiles on the website: five live (one taken off by an admin), one still a draft */

    const coachPhoto = Object.fromEntries(
        await Promise.all(['karim', 'yacine', 'rayan', 'malik', 'nassim'].map(async (k) => [k, await demoImage(`coach-${k}.jpg`)] as const)),
    ) as Record<string, string>;
    // Their account photo too, so their articles and challenges show their face.
    await Promise.all(Object.entries(coachPhoto).map(([k, photo]) => User.updateOne({ _id: id[k] }, { $set: { profile_image: photo } })));

    interface ProfileSpec {
        who: string;
        speciality: 'training' | 'nutrition' | 'both';
        years?: number;
        headline: { en?: string; ar?: string };
        bio: { en?: string; ar?: string };
        socials?: Record<string, string>;
        /** Days since it went live; none for a draft. */
        live?: number;
        hidden?: number;
    }
    const profileSpec: ProfileSpec[] = [
        {
            who: 'karim', speciality: 'training', years: 9, live: 60,
            headline: { en: 'Strength coach for beginners and returners', ar: 'مدرب قوة للمبتدئين والعائدين إلى التمرين' },
            bio: {
                en: 'I have coached strength training in Algiers for nine years, mostly people who had never lifted before or were coming back after a long break. My plans start light and build week by week, so you learn each movement before you load it.\n\nI run the Muscle Burn challenge on FitVibe. Expect short, focused sessions and honest feedback on your form.',
                ar: 'أدرّب على تمارين القوة في الجزائر العاصمة منذ تسع سنوات، وأغلب من أدرّبهم لم يرفعوا الأوزان من قبل أو يعودون بعد انقطاع طويل. تبدأ خططي بأوزان خفيفة وتتدرّج أسبوعًا بعد أسبوع، حتى تتقن كل حركة قبل أن تزيد الحمل.\n\nأشرف على تحدي حرق العضلات في FitVibe. انتظر حصصًا قصيرة ومركّزة وملاحظات صريحة على أدائك.',
            },
            socials: { instagram: 'https://www.instagram.com/', youtube: 'https://www.youtube.com/' },
        },
        {
            who: 'yacine', speciality: 'training', years: 14, live: 52,
            headline: { en: 'Calisthenics and bodyweight training', ar: 'الكاليستنكس وتمارين وزن الجسم' },
            bio: {
                en: 'A pull-up bar and a bit of floor space are all you need. I teach calisthenics from the first assisted pull-up to the muscle-up, with plans you can follow in a park, a living room or a hotel room.',
                ar: 'كل ما تحتاجه هو عقلة ومساحة صغيرة على الأرض. أعلّم الكاليستنكس من أول عقلة بمساعدة حتى حركة الصعود الكامل، بخطط يمكنك اتباعها في الحديقة أو في غرفة الجلوس أو في الفندق.',
            },
            socials: { instagram: 'https://www.instagram.com/', tiktok: 'https://www.tiktok.com/' },
        },
        {
            who: 'rayan', speciality: 'nutrition', years: 7, live: 40,
            headline: { en: 'Sports nutritionist', ar: 'أخصائي تغذية رياضية' },
            bio: {
                en: 'I help members eat for the training they do: enough protein, carbohydrates around the sessions, and meals they actually like. No banned foods, just plates that fit your week and your budget.',
                ar: 'أساعد الأعضاء على أن يأكلوا بما يناسب تمارينهم: بروتين كافٍ، وكربوهيدرات حول الحصص، ووجبات يحبونها فعلًا. لا أطعمة ممنوعة، بل أطباق تناسب أسبوعك وميزانيتك.',
            },
            socials: { instagram: 'https://www.instagram.com/', facebook: 'https://www.facebook.com/' },
        },
        {
            // English only: Arabic visitors see the English text, marked as such.
            who: 'malik', speciality: 'both', years: 11, live: 21,
            headline: { en: 'Training and nutrition for busy people' },
            bio: {
                en: 'Three 30-minute sessions a week and a simple way of eating: that is where most of my members start. I combine training and nutrition plans so they work together, and adjust them as your weeks change.',
            },
            socials: { website: 'https://example.com/' },
        },
        {
            who: 'nassim', speciality: 'training', years: 30, live: 25, hidden: 4,
            headline: { en: 'Mobility and strength after 50', ar: 'الحركة والقوة بعد الخمسين' },
            bio: {
                en: 'Thirty years of coaching taught me that it is never too late to get stronger. My sessions focus on mobility, balance and steady strength, at a pace your joints will thank you for.',
                ar: 'علّمتني ثلاثون سنة من التدريب أنه لا يفوت الأوان أبدًا لتصبح أقوى. تركّز حصصي على الحركة والتوازن والقوة الثابتة، بوتيرة تريح مفاصلك.',
            },
        },
        {
            // A draft: everything but the photo.
            who: 'sofia', speciality: 'nutrition', years: 5,
            headline: { en: 'Nutrition coach for everyday eating' },
            bio: {
                en: 'Healthy eating should fit into a normal week. I build meal plans around food you already know, with simple swaps and a weekly shopping list, so you never have to cook twice a day.',
            },
        },
    ];
    const coachName = (k: string) => {
        const p = PEOPLE.find((x) => x.key === k)!;
        return `${p.first} ${p.last}`;
    };
    const profileDocs = await CoachProfile.insertMany(
        profileSpec.map((c, order) => {
            const _id = new Types.ObjectId();
            return {
                _id,
                userId: id[c.who],
                slug: slug(coachName(c.who), _id),
                speciality: c.speciality,
                headline: c.headline,
                bio: c.bio,
                ...(c.years !== undefined ? { experienceYears: c.years } : {}),
                ...(coachPhoto[c.who] ? { photo: coachPhoto[c.who] } : {}),
                ...(c.socials ? { socials: c.socials } : {}),
                isPublished: c.live !== undefined,
                ...(c.live !== undefined ? { publishedAt: ago(c.live, 2) } : {}),
                ...(c.hidden !== undefined ? { hiddenAt: ago(c.hidden, 1), hiddenBy: id.admin } : {}),
                order,
                createdAt: ago(c.live ?? 1, 6),
                updatedAt: ago(Math.min(c.live ?? 1, 3), 2),
            };
        }),
    );

    /* Partner logos: four on the website, one waiting */

    const partnerSpec = [
        { name: 'IronLeaf Gym & Studio', file: 'partner-ironleaf.png', url: 'https://example.com/', isPublished: true, at: 80 },
        { name: 'Oasis Juice Bar', file: 'partner-oasis.png', isPublished: true, at: 70 },
        { name: 'Kinetic Physio Clinic', file: 'partner-kinetic.png', isPublished: true, at: 55 },
        { name: 'Summit Sportswear', file: 'partner-summit.png', isPublished: true, at: 30 },
        { name: 'Northline Bikes', file: 'partner-northline.png', isPublished: false, at: 2 },
    ];
    const partnerDocs = await Partner.insertMany(
        await Promise.all(
            partnerSpec.map(async ({ file, at, ...p }, order) => ({
                ...p,
                logo: await demoImage(file),
                order,
                createdBy: id.admin,
                createdAt: ago(at, 3),
                updatedAt: ago(at, 3),
            })),
        ),
    );
    const profileOf = (k: string) => profileDocs.find((p) => String(p.userId) === String(id[k]))!;

    const article = (title: string) => articleDocs.find((a) => a.title === title)!;
    await AuditLog.insertMany([
        { actorId: id.sofia, action: 'article.published', targetType: 'article', targetId: article('A 20-minute session for busy days')._id, targetLabel: 'A 20-minute session for busy days', changes: { status: { from: 'draft', to: 'published' } }, createdAt: ago(5, 3) },
        { actorId: id.karim, action: 'article.created', targetType: 'article', targetId: article('كيف تبدأ بالأوزان الحرة')._id, targetLabel: 'كيف تبدأ بالأوزان الحرة', createdAt: ago(2, 5) },
        { actorId: id.admin, action: 'article.archived', targetType: 'article', targetId: article('Eat the rainbow: more vegetables in every meal')._id, targetLabel: 'Eat the rainbow: more vegetables in every meal', changes: { status: { from: 'published', to: 'archived' } }, createdAt: ago(20, 1) },
        { actorId: id.admin, action: 'website.testimonial_published', targetType: 'testimonial', targetId: testimonialDocs[0]._id, targetLabel: testimonialDocs[0].name, changes: { isPublished: { from: false, to: true } }, createdAt: ago(25, 4) },
        { actorId: id.karim, action: 'coach_profile.published', targetType: 'coach_profile', targetId: profileOf('karim')._id, targetLabel: coachName('karim'), changes: { isPublished: { from: false, to: true } }, createdAt: ago(60, 2) },
        { actorId: id.malik, action: 'coach_profile.published', targetType: 'coach_profile', targetId: profileOf('malik')._id, targetLabel: coachName('malik'), changes: { isPublished: { from: false, to: true } }, createdAt: ago(21, 2) },
        { actorId: id.admin, action: 'website.coach_hidden', targetType: 'coach_profile', targetId: profileOf('nassim')._id, targetLabel: coachName('nassim'), createdAt: ago(4, 1) },
        { actorId: id.sofia, action: 'coach_profile.updated', targetType: 'coach_profile', targetId: profileOf('sofia')._id, targetLabel: coachName('sofia'), createdAt: ago(1, 2) },
        { actorId: id.admin, action: 'website.partner_created', targetType: 'partner', targetId: partnerDocs[4]._id, targetLabel: partnerDocs[4].name, changes: { isPublished: { from: null, to: false } }, createdAt: ago(2, 3) },
    ]);

    /* Reminder job history: the server records real runs itself; these fill the last day */

    const runs: Array<{ job: 'water_reminders' | 'workout_reminders' | 'meal_reminders'; at: Date; ok: boolean; detail?: string; stats?: JobRunStats; error?: string }> = [];
    const onTheHour = (d: Date) => new Date(Math.floor(d.getTime() / HOUR) * HOUR);
    for (let h = 1; h <= 23; h += 2) {
        const sent = (h * 7) % 4;
        runs.push({ job: 'water_reminders', at: onTheHour(ago(0, h)), ok: true, stats: { checked: sent + 2, sent, failed: h === 9 ? 1 : 0, skipped: 2 - (h === 9 ? 1 : 0) } });
    }
    for (const d of [0, 1]) {
        const at = new Date(utcDay(ago(d)).getTime() + 8 * HOUR);
        if (at.getTime() < now.getTime()) runs.push({ job: 'workout_reminders', at, ok: true, stats: { checked: 14, sent: 9 - d, failed: d, skipped: 5 } });
    }
    const mealSlots: Array<[number, string]> = [[7, 'Breakfast'], [11, 'Lunch'], [15, 'Snacks'], [19, 'Dinner']];
    for (const d of [0, 1]) {
        for (const [hour, meal] of mealSlots) {
            const at = new Date(utcDay(ago(d)).getTime() + hour * HOUR);
            if (at.getTime() >= now.getTime() || now.getTime() - at.getTime() > DAY) continue;
            const failed = meal === 'Snacks' && d === 1;
            runs.push(
                failed
                    ? { job: 'meal_reminders', at, ok: false, detail: meal, error: 'KafkaJSNumberOfRetriesExceeded: Connection timeout' }
                    : { job: 'meal_reminders', at, ok: true, detail: meal, stats: { checked: 12, sent: 7, failed: 0, skipped: 5 } },
            );
        }
    }
    // Keyed by job and minute, so running the seed again updates these runs instead of adding more.
    await Promise.all(runs.map((r) => JobRun.updateOne({ job: r.job, at: r.at }, { $set: r }, { upsert: true })));

    // Only where the server has never reported: once it runs, it keeps these up to date itself.
    for (const job of ['water_reminders', 'workout_reminders', 'meal_reminders'] as const) {
        if (await JobStatus.exists({ job })) continue;
        const last = runs.filter((r) => r.job === job && r.ok).sort((a, b) => b.at.getTime() - a.at.getTime())[0];
        await JobStatus.create({
            job,
            available: true,
            startedAt: now,
            lastTickAt: now,
            ...(last ? { lastRunAt: last.at, lastRunOk: true, lastStats: last.stats, ...(last.detail ? { lastRunDetail: last.detail } : {}) } : {}),
        });
    }

    return {
        users: PEOPLE.length,
        userSettings: await UserSettings.countDocuments({ userId: { $in: Object.values(id) } }),
        dailyLogins: await DailyLogin.countDocuments({ userId: { $in: Object.values(id) } }),
        drinkWaterTasks: waterTasks.length,
        dailyTasks: dailyTasks.length,
        memberPlanCopies: trainingCopies.length + mealCopies.length + pastTraining.length + pastMeals.length,
        coachChallenges: 2,
        coachWorkoutsAndMeals: 3,
        enrollments: await UserChallenge.countDocuments({ userId: { $in: Object.values(id) } }),
        posts: postDocs.length,
        comments: commentDocs.length,
        reactions: reactionDocs.length,
        reports: await Report.countDocuments({ reporterId: { $in: Object.values(id) } }),
        notifications: notificationDocs.length,
        subscriptions: subscriptionDocs.length,
        paymentEvents: paymentEvents.length,
        broadcasts: broadcastDocs.length,
        auditEntries: await AuditLog.countDocuments({ actorId: id.admin }),
        jobRuns: runs.length,
        contactMessages: contactDocs.length,
        newsletterSubscribers: subscriberDocs.length,
        articles: articleDocs.length,
        testimonials: testimonialDocs.length,
        coachProfiles: profileDocs.length,
        partners: partnerDocs.length,
    };
}
