import bcrypt from 'bcrypt';
import { Types } from 'mongoose';
import User from '@/infrastructure/database/models/userModel';
import Subscription from '@/infrastructure/database/models/subscriptionModel';
import UserChallenge from '@/infrastructure/database/models/userChallengeModel';
import Challenge from '@/infrastructure/database/models/challengeModel';
import DailyLogin from '@/infrastructure/database/models/dailyLoginModel';
import UserSettings from '@/infrastructure/database/models/userSettingsModel';
import DailyTasks from '@/infrastructure/database/models/dailyTasksModel';
import DrinkWaterTask from '@/infrastructure/database/models/drinkWaterTaskModel';
import DailyTrainingPlanner from '@/infrastructure/database/models/dailyTrainingPlannerModel';
import DailyMeals from '@/infrastructure/database/models/dailyMealsModel';
import Notification from '@/infrastructure/database/models/notificationModel';
import { Post, Comment, Reaction } from '@/infrastructure/database/models/challengeCommunityModel';
import Report from '@/infrastructure/database/models/reportModel';
import { invalidateChallengeFeed } from './ChallengeCommunityService';
import AuditService from './AuditService';
import AdminSubscriptionService, { STATE_MATCH } from './AdminSubscriptionService';
import type AdminCommunityService from './AdminCommunityService';
import type ReminderHealthService from './ReminderHealthService';
import type WebsiteService from './WebsiteService';
import { FREE_ACCESS_GATEWAY, LIVE_STATUSES } from '@/domain/constants/PlanConstants';
import { HttpError } from '../utils/httpError';
import { ListQuery, ListResult, listResult, searchFilter } from '../utils/listQuery';

type AccountType = 'client' | 'coach' | 'admin';
type AccountStatus = 'active' | 'suspended';
type CoachApproval = 'pending' | 'approved' | 'rejected';

const ACCOUNT_TYPES: AccountType[] = ['client', 'coach', 'admin'];
const TIERS = ['standard', 'professional', 'ultimate'];

/** Fields an admin sees. The password hash and device token never leave the server. */
const VIEW_FIELDS =
    'username email first_name last_name account_type accountStatus coachApproval subscriptionTier subscriptionStatus ' +
    'profile_image city country age gender email_verified assignedCoachId createdAt';

export interface AdminUserView {
    _id: string;
    username: string;
    email: string;
    first_name: string;
    last_name: string;
    account_type: AccountType;
    accountStatus: AccountStatus;
    coachApproval: CoachApproval | null;
    subscriptionTier: string;
    subscriptionStatus: string | null;
    profile_image?: string;
    city?: string;
    country?: string;
    age?: number;
    gender?: string;
    email_verified: boolean;
    assignedCoachId: string | null;
    joinedAt: Date;
}

export interface UserFilters {
    type?: string;
    status?: string;
    tier?: string;
    approval?: string;
}

interface Actor {
    _id: Types.ObjectId | string;
}

function toView(u: any): AdminUserView {
    return {
        _id: String(u._id),
        username: u.username,
        email: u.email,
        first_name: u.first_name ?? '',
        last_name: u.last_name ?? '',
        account_type: u.account_type,
        accountStatus: u.accountStatus === 'suspended' ? 'suspended' : 'active',
        // Coaches without a value predate approval and count as approved.
        coachApproval: u.account_type === 'coach' ? (u.coachApproval ?? 'approved') : null,
        subscriptionTier: u.subscriptionTier ?? 'standard',
        subscriptionStatus: u.subscriptionStatus ?? null,
        profile_image: u.profile_image,
        city: u.city,
        country: u.country,
        age: u.age,
        gender: u.gender,
        email_verified: Boolean(u.email_verified),
        assignedCoachId: u.assignedCoachId ? String(u.assignedCoachId) : null,
        // Users created before timestamps were added: an ObjectId carries its creation time.
        joinedAt: u.createdAt ?? new Types.ObjectId(String(u._id)).getTimestamp(),
    };
}

const label = (u: { first_name?: string; last_name?: string; username?: string }) =>
    `${u.first_name ?? ''} ${u.last_name ?? ''}`.trim() || u.username || 'Unknown';

export const approvedCoach = { account_type: 'coach', coachApproval: { $nin: ['pending', 'rejected'] } };
export const notSuspended = { accountStatus: { $ne: 'suspended' } };

export default class AdminUserService {
    constructor(
        private readonly audit: AuditService,
        private readonly subscriptions: AdminSubscriptionService,
        private readonly community: AdminCommunityService,
        private readonly reminders: ReminderHealthService,
        private readonly website: WebsiteService,
    ) {}

    /* ── Reading ─────────────────────────────────────────────────────── */

    async summary() {
        const weekAgo = Types.ObjectId.createFromTime(Math.floor((Date.now() - 7 * 24 * 60 * 60 * 1000) / 1000));
        const [members, coaches, admins, pendingCoaches, suspended, newThisWeek, paymentProblems, openReports, reminderProblems, newMessages] = await Promise.all([
            User.countDocuments({ account_type: 'client' }),
            User.countDocuments(approvedCoach),
            User.countDocuments({ account_type: 'admin' }),
            User.countDocuments({ account_type: 'coach', coachApproval: 'pending' }),
            User.countDocuments({ accountStatus: 'suspended' }),
            User.countDocuments({ _id: { $gte: weekAgo } }),
            Subscription.countDocuments(STATE_MATCH.problems),
            this.community.openReportCount(),
            this.reminders.problemCount(),
            this.website.newMessageCount(),
        ]);
        return { members, coaches, admins, pendingCoaches, suspended, newThisWeek, paymentProblems, openReports, reminderProblems, newMessages };
    }

    async listUsers(q: ListQuery, filters: UserFilters): Promise<ListResult<AdminUserView>> {
        const and: Record<string, unknown>[] = [];
        const search = searchFilter(q.search, ['username', 'email', 'first_name', 'last_name']);
        if (search.$and) and.push(...(search.$and as Record<string, unknown>[]));
        if (filters.type && ACCOUNT_TYPES.includes(filters.type as AccountType)) and.push({ account_type: filters.type });
        if (filters.status === 'suspended') and.push({ accountStatus: 'suspended' });
        if (filters.status === 'active') and.push(notSuspended);
        if (filters.tier && TIERS.includes(filters.tier)) and.push({ subscriptionTier: filters.tier });
        if (filters.approval === 'approved') and.push(approvedCoach);
        if (filters.approval === 'pending' || filters.approval === 'rejected') {
            and.push({ account_type: 'coach', coachApproval: filters.approval });
        }
        const query = and.length ? { $and: and } : {};

        const [rows, total] = await Promise.all([
            User.find(query).select(VIEW_FIELDS).sort(q.sort).skip(q.skip).limit(q.limit).lean(),
            User.countDocuments(query),
        ]);
        return listResult(rows.map(toView), total, q);
    }

    async getUser(id: string) {
        const user: any = await User.findById(id).select(`${VIEW_FIELDS} client`).lean();
        if (!user) throw new HttpError(404, 'not_found', 'This account does not exist.');
        const isCoach = user.account_type === 'coach';

        const [subscription, joined, login, coach, members, membersTotal, createdChallenges, history] = await Promise.all([
            Subscription.findOne({ userId: id }).lean(),
            UserChallenge.find({ userId: id }).sort({ joinedAt: -1 }).limit(20).populate('challengeId', 'title durationDays').lean(),
            DailyLogin.findOne({ userId: id }).select('streakCount lastLoginDate').lean(),
            user.assignedCoachId ? User.findById(user.assignedCoachId).select('username first_name last_name').lean() : null,
            isCoach ? User.find({ assignedCoachId: id }).select(VIEW_FIELDS).sort({ first_name: 1 }).limit(50).lean() : [],
            isCoach ? User.countDocuments({ assignedCoachId: id }) : 0,
            isCoach ? Challenge.countDocuments({ createdBy: id }) : 0,
            this.audit.list({ skip: 0, limit: 20 }, { targetId: id }),
        ]);

        const c: any = user.client;
        return {
            user: toView(user),
            client: c
                ? { weight: c.weight, height: c.height, goal: c.personal_goals?.goal ?? null, weightGoal: c.personal_goals?.weight_goal ?? null }
                : null,
            subscription: subscription ? this.subscriptions.describe(subscription) : null,
            challenges: (joined as any[]).map((uc) => ({
                _id: String(uc._id),
                challengeId: uc.challengeId?._id ? String(uc.challengeId._id) : null,
                title: uc.challengeId?.title ?? null,
                durationDays: uc.challengeId?.durationDays ?? null,
                status: uc.status,
                earnedPoints: uc.earnedPoints ?? 0,
                completedDays: uc.completedDays?.length ?? 0,
                joinedAt: uc.joinedAt,
            })),
            loginStreak: login ? { streakCount: (login as any).streakCount, lastLoginDate: (login as any).lastLoginDate } : null,
            assignedCoach: coach ? { _id: String((coach as any)._id), name: label(coach as any) } : null,
            members: { items: (members as any[]).map(toView), total: membersTotal },
            createdChallenges,
            history: history.items,
        };
    }

    /* ── Changing ────────────────────────────────────────────────────── */

    async createUser(actor: Actor, body: any): Promise<AdminUserView> {
        const account_type = body?.account_type;
        if (account_type !== 'admin' && account_type !== 'coach') {
            throw new HttpError(400, 'invalid_account_type', 'Admins can create admin or coach accounts. Members sign up in the app.');
        }
        const username = String(body?.username ?? '').trim();
        const email = String(body?.email ?? '').trim().toLowerCase();
        const password = String(body?.password ?? '');
        const first_name = String(body?.first_name ?? '').trim();
        const last_name = String(body?.last_name ?? '').trim();
        const age = Number(body?.age);
        const gender = body?.gender;

        if (!/^[A-Za-z0-9_.]{3,30}$/.test(username)) {
            throw new HttpError(400, 'invalid_username', 'Use 3 to 30 letters, numbers, dots or underscores for the username.');
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'invalid_email', 'Enter a valid email address.');
        if (password.length < 8) throw new HttpError(400, 'weak_password', 'Use at least 8 characters for the password.');
        if (!first_name || !last_name) throw new HttpError(400, 'name_required', 'Enter a first and last name.');
        if (!Number.isInteger(age) || age < 16 || age > 99) throw new HttpError(400, 'invalid_age', 'Enter an age between 16 and 99.');
        if (gender !== 'Male' && gender !== 'Female') throw new HttpError(400, 'invalid_gender', 'Choose a gender.');

        const clash: any = await User.findOne({ $or: [{ username }, { email }] }).select('username email').lean();
        if (clash) {
            throw clash.username === username
                ? new HttpError(409, 'username_taken', 'Another account already uses this username.')
                : new HttpError(409, 'email_taken', 'Another account already uses this email.');
        }

        const created = await User.create({
            username,
            email,
            password: await bcrypt.hash(password, await bcrypt.genSalt()),
            account_type,
            first_name,
            last_name,
            age,
            gender,
            email_verified: false,
            accountStatus: 'active',
            ...(account_type === 'coach' ? { coachApproval: 'approved' } : {}),
        });

        await this.audit.record({
            actorId: actor._id,
            action: 'user.created',
            targetType: 'user',
            targetId: created._id as Types.ObjectId,
            targetLabel: label(created),
            changes: { account_type: { from: null, to: account_type } },
        });
        return toView(created.toObject());
    }

    /**
     * PATCH body may hold accountStatus, account_type and assignedCoachId (null to unassign).
     * Guard rails: no admin changes their own status or type, and FitVibe always keeps one active admin.
     */
    async updateUser(actor: Actor, id: string, patch: any) {
        const user: any = await User.findById(id).lean();
        if (!user) throw new HttpError(404, 'not_found', 'This account does not exist.');
        const isSelf = String(user._id) === String(actor._id);
        const $set: Record<string, unknown> = {};
        const $unset: Record<string, 1> = {};
        const entries: Array<Parameters<AuditService['record']>[0]> = [];
        const base = { actorId: actor._id, targetType: 'user' as const, targetId: user._id, targetLabel: label(user) };
        let accountType: AccountType = user.account_type;
        let unassignMembers = false;

        if (patch?.accountStatus !== undefined) {
            if (patch.accountStatus !== 'active' && patch.accountStatus !== 'suspended') {
                throw new HttpError(400, 'invalid_status', 'Status must be active or suspended.');
            }
            const current: AccountStatus = user.accountStatus === 'suspended' ? 'suspended' : 'active';
            if (patch.accountStatus !== current) {
                if (isSelf) throw new HttpError(409, 'cannot_change_self', "You can't suspend your own account.");
                if (user.account_type === 'admin' && patch.accountStatus === 'suspended') await this.ensureAnotherAdmin(id);
                $set.accountStatus = patch.accountStatus;
                entries.push({
                    ...base,
                    action: patch.accountStatus === 'suspended' ? 'user.suspended' : 'user.reactivated',
                    changes: { accountStatus: { from: current, to: patch.accountStatus } },
                });
            }
        }

        if (patch?.account_type !== undefined) {
            if (!ACCOUNT_TYPES.includes(patch.account_type)) {
                throw new HttpError(400, 'invalid_account_type', 'Account type must be client, coach or admin.');
            }
            if (patch.account_type !== user.account_type) {
                if (isSelf) throw new HttpError(409, 'cannot_change_self', "You can't change your own account type.");
                if (user.account_type === 'admin') await this.ensureAnotherAdmin(id);
                accountType = patch.account_type;
                $set.account_type = accountType;
                // An admin making someone a coach is the approval.
                if (accountType === 'coach') $set.coachApproval = 'approved';
                else $unset.coachApproval = 1;
                if (accountType !== 'client' && user.assignedCoachId) $unset.assignedCoachId = 1;
                if (user.account_type === 'coach') unassignMembers = true;
                entries.push({ ...base, action: 'user.role_changed', changes: { account_type: { from: user.account_type, to: accountType } } });
            }
        }

        if (patch?.assignedCoachId !== undefined) {
            if (accountType !== 'client') {
                throw new HttpError(409, 'not_a_member', 'Only member accounts can be assigned to a coach.');
            }
            const current = user.assignedCoachId ? String(user.assignedCoachId) : null;
            const next = patch.assignedCoachId ? String(patch.assignedCoachId) : null;
            if (next !== current) {
                let coachLabel: string | null = null;
                if (next) {
                    if (!Types.ObjectId.isValid(next)) throw new HttpError(400, 'invalid_coach', 'Choose a coach from the list.');
                    const coach: any = await User.findOne({ _id: next, ...approvedCoach, ...notSuspended }).select('username first_name last_name').lean();
                    if (!coach) throw new HttpError(400, 'invalid_coach', 'Choose an approved, active coach.');
                    coachLabel = label(coach);
                    $set.assignedCoachId = new Types.ObjectId(next);
                    delete $unset.assignedCoachId;
                } else {
                    $unset.assignedCoachId = 1;
                }
                entries.push({ ...base, action: 'user.coach_assigned', changes: { assignedCoach: { from: current, to: coachLabel } } });
            }
        }

        if (entries.length === 0) return this.getUser(id);

        const update: Record<string, unknown> = {};
        if (Object.keys($set).length) update.$set = $set;
        if (Object.keys($unset).length) update.$unset = $unset;
        await User.updateOne({ _id: id }, update);
        if (unassignMembers) await User.updateMany({ assignedCoachId: user._id }, { $unset: { assignedCoachId: 1 } });
        for (const entry of entries) await this.audit.record(entry);
        return this.getUser(id);
    }

    async decideCoach(actor: Actor, id: string, decision: unknown) {
        if (decision !== 'approved' && decision !== 'rejected') {
            throw new HttpError(400, 'invalid_decision', 'Decision must be approved or rejected.');
        }
        const user: any = await User.findById(id).select('account_type coachApproval username first_name last_name').lean();
        if (!user) throw new HttpError(404, 'not_found', 'This account does not exist.');
        if (user.account_type !== 'coach') throw new HttpError(409, 'not_a_coach', 'This account is not a coach.');
        const current: CoachApproval = user.coachApproval ?? 'approved';
        if (current !== decision) {
            await User.updateOne({ _id: id }, { $set: { coachApproval: decision } });
            // A rejected coach no longer looks after members.
            if (decision === 'rejected') await User.updateMany({ assignedCoachId: user._id }, { $unset: { assignedCoachId: 1 } });
            await this.audit.record({
                actorId: actor._id,
                action: decision === 'approved' ? 'coach.approved' : 'coach.rejected',
                targetType: 'user',
                targetId: user._id,
                targetLabel: label(user),
                changes: { coachApproval: { from: current, to: decision } },
            });
        }
        return this.getUser(id);
    }

    /**
     * Deletes an account and the personal data that hangs off it.
     * Refused while a paid subscription is live (Stripe would keep billing) and
     * for a coach who authored challenges (members are enrolled in them).
     */
    async deleteUser(actor: Actor, id: string): Promise<void> {
        const user: any = await User.findById(id).select('account_type subscriptionTier subscriptionStatus username first_name last_name').lean();
        if (!user) throw new HttpError(404, 'not_found', 'This account does not exist.');
        if (String(user._id) === String(actor._id)) throw new HttpError(409, 'cannot_change_self', "You can't delete your own account.");
        if (user.account_type === 'admin') await this.ensureAnotherAdmin(id);

        // A running paid subscription would keep billing after the account is gone. Free access and an
        // unfinished checkout charge nothing, so they don't block. Without a record, the user's own tier decides.
        const subscription: any = await Subscription.findOne({ userId: id }).select('tier status gateway').lean();
        const paidByRecord = subscription && subscription.gateway !== FREE_ACCESS_GATEWAY && LIVE_STATUSES.includes(subscription.status);
        const paidByUser = !subscription && user.subscriptionTier && user.subscriptionTier !== 'standard' && LIVE_STATUSES.includes(user.subscriptionStatus ?? 'active');
        if (paidByRecord || paidByUser) {
            throw new HttpError(409, 'has_paid_subscription', 'This member has a paid subscription. Cancel it first, or suspend the account instead.');
        }
        if (user.account_type === 'coach') {
            const authored = await Challenge.countDocuments({ createdBy: id });
            if (authored > 0) {
                throw new HttpError(409, 'coach_has_challenges', `This coach created ${authored} challenge(s), so the account can't be deleted. Suspend it instead.`);
            }
        }

        const userId = user._id as Types.ObjectId;

        // Challenge enrolments: keep participant counts true.
        const enrolments: any[] = await UserChallenge.find({ userId }).select('challengeId').lean();
        if (enrolments.length) {
            await Challenge.bulkWrite(
                enrolments.map((e) => ({ updateOne: { filter: { _id: e.challengeId }, update: { $inc: { participantsCount: -1 } } } })),
            );
        }

        // Community: the user's posts (with everything on them), then their comments and reactions elsewhere.
        const posts: any[] = await Post.find({ userId }).select('_id challengeId').lean();
        const postIds = posts.map((p) => p._id);
        if (postIds.length) {
            await Promise.all([Comment.deleteMany({ postId: { $in: postIds } }), Reaction.deleteMany({ postId: { $in: postIds } })]);
        }
        // Hidden comments were already taken off their post's count when they were hidden.
        const commented = await this.decrementPerPost(Comment, { userId, hiddenAt: null }, 'commentsCount');
        const reacted = await this.decrementPerPost(Reaction, { userId }, 'reactionsCount');

        // Reports: the member's own reports go with them; open reports about their words are settled as deleted.
        const now = new Date();
        await Promise.all([
            Report.deleteMany({ reporterId: userId }),
            Report.updateMany(
                { status: 'open', $or: [{ authorId: userId }, { postId: { $in: postIds } }] },
                { $set: { status: 'actioned', action: 'deleted', resolvedBy: actor._id, resolvedAt: now } },
            ),
        ]);
        const touchedChallenges = await Post.distinct('challengeId', { _id: { $in: [...commented, ...reacted] } });

        await Promise.all([
            Post.deleteMany({ userId }),
            Comment.deleteMany({ userId }),
            Reaction.deleteMany({ userId }),
            UserChallenge.deleteMany({ userId }),
            Notification.deleteMany({ $or: [{ recipientId: userId }, { actorId: userId }] }),
            UserSettings.deleteMany({ userId }),
            DailyLogin.deleteMany({ userId }),
            DailyTasks.deleteMany({ userId }),
            DrinkWaterTask.deleteMany({ userId }),
            DailyTrainingPlanner.deleteMany({ userId }),
            DailyMeals.deleteMany({ userId }),
            Subscription.deleteMany({ userId }),
            User.updateMany({ assignedCoachId: userId }, { $unset: { assignedCoachId: 1 } }),
        ]);
        await User.deleteOne({ _id: userId });
        const feeds = new Set([...posts.map((p) => String(p.challengeId)), ...touchedChallenges.map(String)]);
        await Promise.all([...feeds].map((id) => invalidateChallengeFeed(id)));

        await this.audit.record({
            actorId: actor._id,
            action: 'user.deleted',
            targetType: 'user',
            targetId: userId,
            targetLabel: label(user),
            changes: { account_type: { from: user.account_type, to: null } },
        });
    }

    /* ── Helpers ─────────────────────────────────────────────────────── */

    /** FitVibe must keep at least one active admin besides the one being changed. */
    private async ensureAnotherAdmin(excludeId: string): Promise<void> {
        const others = await User.countDocuments({ account_type: 'admin', ...notSuspended, _id: { $ne: excludeId } });
        if (others === 0) throw new HttpError(409, 'last_admin', 'FitVibe needs at least one active admin.');
    }

    /** Lowers a post counter by the number of items this user left on posts that stay. */
    /** Takes the user's comments or reactions off each post's count; answers the posts it changed. */
    private async decrementPerPost(
        model: typeof Comment | typeof Reaction,
        match: Record<string, unknown>,
        counter: 'commentsCount' | 'reactionsCount',
    ): Promise<Types.ObjectId[]> {
        const grouped: Array<{ _id: Types.ObjectId; n: number }> = await (model as any).aggregate([
            { $match: match },
            { $group: { _id: '$postId', n: { $sum: 1 } } },
        ]);
        if (grouped.length) {
            await Post.bulkWrite(grouped.map((g) => ({ updateOne: { filter: { _id: g._id }, update: { $inc: { [counter]: -g.n } } } })));
        }
        return grouped.map((g) => g._id);
    }
}
