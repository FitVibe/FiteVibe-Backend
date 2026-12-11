import { Types } from 'mongoose';
import Subscription from '@/infrastructure/database/models/subscriptionModel';
import User from '@/infrastructure/database/models/userModel';
import PaymentEvent from '@/infrastructure/database/models/paymentEventModel';
import { FREE_ACCESS_GATEWAY, LIVE_STATUSES, PLANS } from '@/domain/constants/PlanConstants';
import { SubscriptionTier } from '@/domain/entities/SubscriptionEntity';
import { GatewayError, IPaymentGateway } from '@/domain/gateways/IPaymentGateway';
import AuditService from './AuditService';
import { isLiveRecord } from './SubscriptionService';
import { HttpError } from '../utils/httpError';
import { ListQuery, ListResult, SortSpec, listResult, searchFilter } from '../utils/listQuery';
import { FieldErrors, day, oneOf } from '../utils/validate';

/**
 * problems: payment overdue or unpaid · active: paid up (including ones set to end) · ending: set to end
 * at the period's close · free: free access from an admin · checkout: started paying, never finished ·
 * canceled: ended.
 */
export const SUBSCRIPTION_STATES = ['problems', 'active', 'ending', 'free', 'checkout', 'canceled'] as const;
export type SubscriptionState = (typeof SUBSCRIPTION_STATES)[number];

export const PAID_TIERS = ['professional', 'ultimate'] as const;

const notFree = { gateway: { $ne: FREE_ACCESS_GATEWAY } };
export const STATE_MATCH: Record<SubscriptionState, Record<string, unknown>> = {
    problems: { ...notFree, status: { $in: ['past_due', 'unpaid'] } },
    active: { ...notFree, status: { $in: ['active', 'trialing'] } },
    ending: { ...notFree, status: { $in: LIVE_STATUSES }, cancelAtPeriodEnd: true },
    free: { gateway: FREE_ACCESS_GATEWAY, status: 'active' },
    checkout: { status: { $in: ['incomplete', 'incomplete_expired'] } },
    canceled: { status: 'canceled' },
};

// Subscriptions without a renewal date sort after every dated one.
const NO_DATE = new Date(8_640_000_000_000_000);

export const SUBSCRIPTION_SORTS: Record<string, SortSpec> = {
    recent: { updatedAt: -1, _id: -1 },
    renewal: { renewSort: 1, _id: 1 },
    started: { createdAt: -1, _id: -1 },
};

/** The longest free access an admin can give in one go. */
const MAX_FREE_DAYS = 2 * 366;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface SubscriptionDetailView {
    tier: SubscriptionTier;
    status: string;
    free: boolean;
    gateway: string;
    cancelAtPeriodEnd: boolean;
    currentPeriodStart: Date | null;
    currentPeriodEnd: Date | null;
    startedAt: Date;
    updatedAt: Date | null;
    /** Monthly price of the plan; 0 for free access. */
    priceMonthly: number;
    currency: string;
    dashboardUrl: string | null;
}

export interface AdminSubscriptionView extends SubscriptionDetailView {
    _id: string;
    member: { _id: string; name: string; username: string; email: string; profile_image?: string } | null;
}

interface Actor {
    _id: Types.ObjectId | string;
}

const label = (u: { first_name?: string; last_name?: string; username?: string }) =>
    `${u.first_name ?? ''} ${u.last_name ?? ''}`.trim() || u.username || 'Unknown';

const startOfUtcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

/** Admin view of subscriptions: the list, revenue figures, and cancel / resume / free-access actions. */
export default class AdminSubscriptionService {
    constructor(private readonly gateway: IPaymentGateway, private readonly audit: AuditService) {}

    /* ── Reading ─────────────────────────────────────────────────────── */

    describe(sub: any): SubscriptionDetailView {
        const free = sub.gateway === FREE_ACCESS_GATEWAY;
        const plan = PLANS[sub.tier as SubscriptionTier] ?? PLANS.standard;
        const externalId = sub.gatewaySubscriptionId || sub.stripeSubscriptionId;
        return {
            tier: sub.tier,
            status: sub.status,
            free,
            gateway: sub.gateway,
            cancelAtPeriodEnd: Boolean(sub.cancelAtPeriodEnd),
            currentPeriodStart: sub.currentPeriodStart ?? null,
            currentPeriodEnd: sub.currentPeriodEnd ?? null,
            startedAt: sub.createdAt ?? new Types.ObjectId(String(sub._id)).getTimestamp(),
            updatedAt: sub.updatedAt ?? null,
            priceMonthly: free ? 0 : plan.priceMonthly,
            currency: plan.currency,
            dashboardUrl:
                !free && externalId && sub.gateway === this.gateway.name ? this.gateway.dashboardUrl('subscription', externalId) ?? null : null,
        };
    }

    async forUser(userId: string): Promise<SubscriptionDetailView | null> {
        const sub = await Subscription.findOne({ userId: new Types.ObjectId(userId) }).lean();
        return sub ? this.describe(sub) : null;
    }

    async list(q: ListQuery, filters: { state?: string; tier?: string }): Promise<ListResult<AdminSubscriptionView>> {
        const match: Record<string, unknown>[] = [];
        if (filters.state && (SUBSCRIPTION_STATES as readonly string[]).includes(filters.state)) {
            match.push(STATE_MATCH[filters.state as SubscriptionState]);
        }
        if (filters.tier && (PAID_TIERS as readonly string[]).includes(filters.tier)) match.push({ tier: filters.tier });
        const search = searchFilter(q.search, ['user.username', 'user.email', 'user.first_name', 'user.last_name']);

        const [result] = await Subscription.aggregate([
            ...(match.length ? [{ $match: { $and: match } }] : []),
            {
                $lookup: {
                    from: User.collection.name,
                    localField: 'userId',
                    foreignField: '_id',
                    as: 'user',
                    pipeline: [{ $project: { username: 1, email: 1, first_name: 1, last_name: 1, profile_image: 1 } }],
                },
            },
            { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } },
            ...(search.$and ? [{ $match: search }] : []),
            { $addFields: { renewSort: { $ifNull: ['$currentPeriodEnd', NO_DATE] } } },
            {
                $facet: {
                    items: [{ $sort: q.sort }, { $skip: q.skip }, { $limit: q.limit }],
                    total: [{ $count: 'n' }],
                },
            },
        ]);

        const items = (result?.items ?? []).map(
            (row: any): AdminSubscriptionView => ({
                _id: String(row._id),
                member: row.user
                    ? {
                          _id: String(row.user._id),
                          name: label(row.user),
                          username: row.user.username,
                          email: row.user.email,
                          profile_image: row.user.profile_image,
                      }
                    : null,
                ...this.describe(row),
            }),
        );
        return listResult(items, result?.total?.[0]?.n ?? 0, q);
    }

    /**
     * Who pays for what. Monthly revenue counts paid-up subscriptions at their plan's price;
     * overdue ones are counted apart as revenue at risk. Free access earns nothing.
     */
    async stats() {
        const since = new Date(Date.now() - 30 * DAY_MS);
        const [groups, failedLast30Days] = await Promise.all([
            Subscription.aggregate([
                {
                    $group: {
                        _id: {
                            tier: '$tier',
                            status: '$status',
                            free: { $eq: ['$gateway', FREE_ACCESS_GATEWAY] },
                            ending: { $eq: ['$cancelAtPeriodEnd', true] },
                        },
                        n: { $sum: 1 },
                    },
                },
            ]),
            PaymentEvent.countDocuments({ kind: 'payment_failed', outcome: { $ne: 'ignored' }, occurredAt: { $gte: since } }),
        ]);

        const plans = PAID_TIERS.map((tier) => ({ tier, price: PLANS[tier].priceMonthly, paying: 0, problems: 0, free: 0, mrr: 0 }));
        const totals = { paying: 0, trialing: 0, problems: 0, ending: 0, free: 0, checkout: 0, mrr: 0, atRisk: 0 };

        for (const { _id: g, n } of groups as Array<{ _id: { tier: string; status: string; free: boolean; ending: boolean }; n: number }>) {
            const plan = plans.find((p) => p.tier === g.tier);
            const price = plan?.price ?? 0;
            if (g.free) {
                if (g.status === 'active') {
                    totals.free += n;
                    if (plan) plan.free += n;
                }
                continue;
            }
            if (g.status === 'active') {
                totals.paying += n;
                totals.mrr += n * price;
                if (plan) {
                    plan.paying += n;
                    plan.mrr += n * price;
                }
            } else if (g.status === 'trialing') {
                totals.trialing += n;
            } else if (g.status === 'past_due' || g.status === 'unpaid') {
                totals.problems += n;
                totals.atRisk += n * price;
                if (plan) plan.problems += n;
            } else if (g.status === 'incomplete' || g.status === 'incomplete_expired') {
                totals.checkout += n;
            }
            if (g.ending && LIVE_STATUSES.includes(g.status as any)) totals.ending += n;
        }

        return { currency: PLANS.professional.currency, ...totals, plans, failedLast30Days };
    }

    /* ── Changing ────────────────────────────────────────────────────── */

    /**
     * Cancels a member's subscription. A paid one ends either when the period they paid for closes
     * (they keep the plan until then) or now. Free access always ends now.
     */
    async cancel(actor: Actor, userId: string, body: any): Promise<void> {
        const e = new FieldErrors();
        const when = oneOf(e, 'when', body?.when, ['period_end', 'now'] as const, { required: true });
        e.throwIfAny();

        const { user, sub } = await this.load(userId);
        if (!sub || !isLiveRecord(sub)) throw new HttpError(409, 'no_subscription', 'This member has no running subscription.');
        const base = this.auditBase(actor, user);

        if (sub.gateway === FREE_ACCESS_GATEWAY) {
            await this.endFreeAccess(sub, new Date());
            await this.audit.record({ ...base, action: 'subscription.free_access_ended', changes: { tier: { from: sub.tier, to: 'standard' } } });
            return;
        }

        const externalId = sub.gatewaySubscriptionId || sub.stripeSubscriptionId;
        if (!externalId) throw new HttpError(409, 'no_subscription', 'This member has no running subscription.');

        if (when === 'period_end') {
            if (sub.cancelAtPeriodEnd) return;
            const change = await this.callGateway(() => this.gateway.setCancelAtPeriodEnd(externalId, true));
            const endsAt = change.currentPeriodEnd ?? sub.currentPeriodEnd ?? null;
            await Subscription.updateOne({ _id: sub._id }, { $set: { cancelAtPeriodEnd: true, ...(endsAt ? { currentPeriodEnd: endsAt } : {}) } });
            await this.audit.record({ ...base, action: 'subscription.cancel_scheduled', changes: { endsAt: { from: null, to: endsAt } } });
            return;
        }

        // 'gone' means Stripe had already stopped it; FitVibe's record catches up either way.
        await this.callGateway(() => this.gateway.cancelNow(externalId));
        await Subscription.updateOne({ _id: sub._id }, { $set: { status: 'canceled', cancelAtPeriodEnd: true } });
        await User.updateOne({ _id: user._id }, { $set: { subscriptionTier: 'standard', subscriptionStatus: 'active' } });
        await this.audit.record({ ...base, action: 'subscription.canceled', changes: { tier: { from: sub.tier, to: 'standard' } } });
    }

    /** Withdraws a cancellation set for the period's end: the subscription renews as before. */
    async resume(actor: Actor, userId: string): Promise<void> {
        const { user, sub } = await this.load(userId);
        const externalId = sub?.gatewaySubscriptionId || sub?.stripeSubscriptionId;
        if (!sub || sub.gateway === FREE_ACCESS_GATEWAY || !LIVE_STATUSES.includes(sub.status) || !sub.cancelAtPeriodEnd || !externalId) {
            throw new HttpError(409, 'not_ending', 'This subscription is not set to end.');
        }
        const change = await this.callGateway(() => this.gateway.setCancelAtPeriodEnd(externalId, false));
        await Subscription.updateOne(
            { _id: sub._id },
            { $set: { cancelAtPeriodEnd: false, ...(change.currentPeriodEnd ? { currentPeriodEnd: change.currentPeriodEnd } : {}) } },
        );
        await this.audit.record({
            ...this.auditBase(actor, user),
            action: 'subscription.resumed',
            changes: { endsAt: { from: sub.currentPeriodEnd ?? null, to: null } },
        });
    }

    /**
     * Gives a member a paid plan for free, until a day or with no end. A paid subscription they had
     * running is canceled first, so they stop paying; if the gateway refuses, nothing changes.
     * Giving it again to someone who already has free access changes the plan or end day.
     */
    async giveFreeAccess(actor: Actor, userId: string, body: any): Promise<void> {
        const e = new FieldErrors();
        const tier = oneOf(e, 'tier', body?.tier, PAID_TIERS, { required: true });
        const endsAt = body?.endsAt === null || body?.endsAt === undefined || body?.endsAt === '' ? null : day(e, 'endsAt', body.endsAt);
        if (endsAt) {
            const today = startOfUtcDay(new Date());
            if (endsAt.getTime() <= today.getTime()) e.add('endsAt', 'too_small');
            else if (endsAt.getTime() > today.getTime() + MAX_FREE_DAYS * DAY_MS) e.add('endsAt', 'too_large');
        }
        e.throwIfAny();

        const { user, sub } = await this.load(userId);
        if (user.account_type !== 'client') throw new HttpError(409, 'not_a_member', 'Only member accounts have a plan.');

        const wasFree = Boolean(sub && sub.gateway === FREE_ACCESS_GATEWAY && sub.status === 'active');
        const previousEnd: Date | null = wasFree ? sub.currentPeriodEnd ?? null : null;
        if (wasFree && sub.tier === tier && (previousEnd?.getTime() ?? null) === (endsAt?.getTime() ?? null)) return;

        const changes: Record<string, { from: unknown; to: unknown }> = {
            tier: { from: isLiveRecord(sub) ? sub.tier : 'standard', to: tier },
            endsAt: { from: previousEnd, to: endsAt },
        };

        if (sub && !wasFree && LIVE_STATUSES.includes(sub.status)) {
            const externalId = sub.gatewaySubscriptionId || sub.stripeSubscriptionId;
            if (externalId) {
                await this.callGateway(() => this.gateway.cancelNow(externalId));
                changes.paidSubscription = { from: sub.status, to: 'canceled' };
            }
        }

        await Subscription.updateOne(
            { userId: user._id },
            {
                $set: {
                    userId: user._id,
                    gateway: FREE_ACCESS_GATEWAY,
                    tier,
                    status: 'active',
                    cancelAtPeriodEnd: false,
                    currentPeriodStart: wasFree ? sub.currentPeriodStart ?? new Date() : new Date(),
                    ...(endsAt ? { currentPeriodEnd: endsAt } : {}),
                },
                // The customer id stays, so a later checkout reuses the member's payment details.
                $unset: {
                    gatewaySubscriptionId: 1,
                    stripeSubscriptionId: 1,
                    gatewayPriceId: 1,
                    stripePriceId: 1,
                    ...(endsAt ? {} : { currentPeriodEnd: 1 }),
                },
            },
            { upsert: true },
        );
        await User.updateOne({ _id: user._id }, { $set: { subscriptionTier: tier, subscriptionStatus: 'active' } });
        await this.audit.record({
            ...this.auditBase(actor, user),
            action: wasFree ? 'subscription.free_access_changed' : 'subscription.free_access_given',
            changes,
        });
    }

    /** Ends free access whose last day has passed. Run on a schedule; returns how many ended. */
    async expireFreeAccess(now = new Date()): Promise<number> {
        const due = await Subscription.find({ gateway: FREE_ACCESS_GATEWAY, status: 'active', currentPeriodEnd: { $lte: now } })
            .select('_id userId currentPeriodEnd gateway status')
            .lean();
        let ended = 0;
        for (const sub of due) {
            if (await this.endFreeAccess(sub, null)) ended++;
        }
        return ended;
    }

    /* ── Helpers ─────────────────────────────────────────────────────── */

    private async load(userId: string) {
        const user: any = await User.findById(userId).select('account_type username first_name last_name').lean();
        if (!user) throw new HttpError(404, 'not_found', 'This account does not exist.');
        const sub: any = await Subscription.findOne({ userId: user._id }).lean();
        return { user, sub };
    }

    /** Returns false when it had already ended (another admin, or the schedule, got there first). */
    private async endFreeAccess(sub: any, endedAt: Date | null): Promise<boolean> {
        const res = await Subscription.updateOne(
            { _id: sub._id, gateway: FREE_ACCESS_GATEWAY, status: 'active' },
            { $set: { status: 'canceled', ...(endedAt ? { currentPeriodEnd: endedAt } : {}) } },
        );
        if (res.modifiedCount === 0) return false;
        await User.updateOne({ _id: sub.userId }, { $set: { subscriptionTier: 'standard', subscriptionStatus: 'active' } });
        return true;
    }

    private auditBase(actor: Actor, user: any) {
        return { actorId: actor._id, targetType: 'user' as const, targetId: user._id as Types.ObjectId, targetLabel: label(user) };
    }

    /** Gateway refusals become API errors; FitVibe's record is only changed after the gateway agreed. */
    private async callGateway<T>(fn: () => Promise<T>): Promise<T> {
        try {
            return await fn();
        } catch (error) {
            if (error instanceof GatewayError && error.reason === 'gone') {
                throw new HttpError(409, 'subscription_gone', 'The payment provider no longer has this subscription running. Cancel it now to update FitVibe.');
            }
            if (error instanceof GatewayError) {
                throw new HttpError(502, 'gateway_refused', `The payment provider didn't accept the change: ${error.message}`);
            }
            throw error;
        }
    }
}
