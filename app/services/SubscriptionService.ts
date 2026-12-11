import { Types } from "mongoose";
import { ISubscriptionRepository } from "@/domain/repositories/ISubscriptionRepository";
import { IUserRepository } from "@/domain/repositories/IUserRepository";
import { FREE_ACCESS_GATEWAY, LIVE_STATUSES, PLANS } from "@/domain/constants/PlanConstants";
import { SubscriptionEntity, SubscriptionTier } from "@/domain/entities/SubscriptionEntity";
import { IPaymentGateway, InitPaymentResult, WebhookEventPayload } from "@/domain/gateways/IPaymentGateway";
import PaymentEventService, { HandledEvent } from "./PaymentEventService";

/** The record still gives the member a plan: a running paid subscription, or free access from an admin. */
export function isLiveRecord(sub: Pick<SubscriptionEntity, 'gateway' | 'status'> | null | undefined): boolean {
    if (!sub) return false;
    return sub.gateway === FREE_ACCESS_GATEWAY ? sub.status === 'active' : LIVE_STATUSES.includes(sub.status);
}

export interface PaymentInitResponse {
    gateway: string;
    customerId: string;
    subscriptionId: string;
    /**
     * Generic client payload for the mobile SDK (Stripe, PayPal, etc.)
     */
    clientPayload: Record<string, any>;
}

export type PaymentSheetResponse = PaymentInitResponse;

export default class SubscriptionService {
    private subscriptionRepo: ISubscriptionRepository;
    private userRepo: IUserRepository;
    private paymentGateway: IPaymentGateway;
    private paymentEvents: PaymentEventService;

    constructor(
        subscriptionRepo: ISubscriptionRepository,
        userRepo: IUserRepository,
        paymentGateway: IPaymentGateway,
        paymentEvents: PaymentEventService
    ) {
        this.subscriptionRepo = subscriptionRepo;
        this.userRepo = userRepo;
        this.paymentGateway = paymentGateway;
        this.paymentEvents = paymentEvents;
    }

    /**
     * Lists all available plans with user's current subscription tier.
     */
    public async getPlans(userId: string) {
        const user = await this.userRepo.findById(userId);
        const currentTier = user?.subscriptionTier || 'standard';

        const plansFormatted = Object.values(PLANS).map((plan) => ({
            ...plan,
            isCurrent: plan.id === currentTier,
        }));

        const subscriptionStatus = currentTier === 'standard' ? 'active' : (user?.subscriptionStatus || 'active');

        return {
            plans: plansFormatted,
            currentTier,
            subscriptionStatus,
            activeGateway: this.paymentGateway.name,
        };
    }

    /**
     * Retrieves current active subscription details for the client.
     */
    public async getCurrentSubscription(userId: string) {
        const user = await this.userRepo.findById(userId);
        const subscription = await this.subscriptionRepo.findByUserId(userId);
        const currentTier = user?.subscriptionTier || 'standard';
        const planDetails = PLANS[currentTier] || PLANS.standard;

        // On the standard free tier, account access is always active
        const status = currentTier === 'standard' ? 'active' : (subscription?.status || user?.subscriptionStatus || 'active');

        return {
            tier: currentTier,
            status,
            plan: planDetails,
            gateway: subscription?.gateway || this.paymentGateway.name,
            subscriptionDetails: subscription ? {
                gateway: subscription.gateway || this.paymentGateway.name,
                gatewayCustomerId: subscription.gatewayCustomerId || subscription.stripeCustomerId,
                gatewaySubscriptionId: subscription.gatewaySubscriptionId || subscription.stripeSubscriptionId,
                status: subscription.status,
                currentPeriodStart: subscription.currentPeriodStart,
                currentPeriodEnd: subscription.currentPeriodEnd,
                cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
            } : null,
        };
    }

    /**
     * Prepares in-app payment initialization by delegating to the active IPaymentGateway Strategy.
     */
    public async createPaymentSheetData(userId: string, planId: SubscriptionTier): Promise<PaymentInitResponse> {
        if (planId !== 'professional' && planId !== 'ultimate') {
            throw new Error('Only paid plans (Professional or Ultimate) require payment');
        }

        const user = await this.userRepo.findById(userId);
        if (!user) {
            throw new Error('User not found');
        }

        const plan = PLANS[planId];
        if (!plan) {
            throw new Error('Invalid plan selected');
        }

        const existingSub = await this.subscriptionRepo.findByUserId(userId);
        const existingCustomerId = existingSub?.gatewayCustomerId || existingSub?.stripeCustomerId;

        // Delegate payment initialization to Strategy
        const initResult: InitPaymentResult = await this.paymentGateway.initPayment({
            userId: user._id?.toString() || userId,
            userEmail: user.email,
            userName: `${user.first_name || ''} ${user.last_name || ''}`.trim() || user.username,
            planId,
            planName: plan.name,
            amountInCents: plan.priceMonthly * 100,
            existingCustomerId,
        });

        // Store the pending subscription, unless the member still has a running plan: overwriting it would
        // lose track of a subscription Stripe keeps billing. The payment webhook switches them over once paid.
        if (!isLiveRecord(existingSub)) await this.subscriptionRepo.upsertByUserId(userId, {
            userId: new Types.ObjectId(userId) as any,
            gateway: initResult.gateway,
            gatewayCustomerId: initResult.customerId,
            gatewaySubscriptionId: initResult.subscriptionId,
            stripeCustomerId: initResult.customerId,
            stripeSubscriptionId: initResult.subscriptionId,
            tier: planId,
            status: 'incomplete',
            cancelAtPeriodEnd: false,
        });

        return {
            gateway: initResult.gateway,
            customerId: initResult.customerId,
            subscriptionId: initResult.subscriptionId,
            clientPayload: initResult.clientPayload,
        };
    }

    /**
     * Cancels subscription via active gateway and immediately reverts user to standard tier.
     */
    public async cancelSubscription(userId: string) {
        const sub = await this.subscriptionRepo.findByUserId(userId);
        const externalSubscriptionId = sub?.gatewaySubscriptionId || sub?.stripeSubscriptionId;

        if (!sub || !externalSubscriptionId) {
            throw new Error('No active subscription found to cancel');
        }

        // Only mark it canceled once the gateway has stopped billing (or no longer has it running).
        try {
            await this.paymentGateway.cancelNow(externalSubscriptionId);
        } catch (error: any) {
            console.error('[SubscriptionService] cancel refused by gateway:', error?.message);
            throw new Error('The payment provider could not cancel the subscription. Nothing was changed; try again later.');
        }

        // Update database records. The record keeps the plan it was for; the member's own tier drops to standard.
        await this.subscriptionRepo.update(sub._id!, {
            status: 'canceled',
            cancelAtPeriodEnd: true,
        });

        await this.userRepo.update(userId, {
            subscriptionTier: 'standard',
            subscriptionStatus: 'active',
        });

        return {
            success: true,
            message: 'Subscription canceled successfully. Access reverted to Standard Free tier.',
        };
    }

    /**
     * Handles webhook events in a gateway-agnostic manner. Each event is stored with what it did,
     * and an event already handled is acknowledged without being applied twice.
     */
    public async handleWebhook(rawBody: Buffer | string, signature: string, headers?: Record<string, any>) {
        // Delegate verification and normalization to Strategy
        const event = await this.paymentGateway.verifyAndParseWebhook(rawBody, signature, headers);
        if (event.eventType === 'other') return { received: true };

        console.log(`[SubscriptionService] Processing normalized webhook event: ${event.eventType} (Gateway: ${this.paymentGateway.name})`);

        if (await this.paymentEvents.alreadyHandled(event.eventId)) {
            return { received: true, duplicate: true };
        }

        let handled: HandledEvent;
        try {
            handled = await this.applyEvent(event);
        } catch (error: any) {
            // Answering with an error makes the gateway deliver it again later.
            await this.paymentEvents.record(event, { outcome: 'failed', userId: event.userId, reason: 'error', note: String(error?.message ?? error) });
            throw error;
        }
        await this.paymentEvents.record(event, handled);
        return { received: true };
    }

    private applyEvent(event: WebhookEventPayload): Promise<HandledEvent> {
        switch (event.eventType) {
            case 'payment_succeeded':
                return this.onPaymentSucceeded(event);
            case 'subscription_updated':
                return this.onSubscriptionUpdated(event);
            case 'subscription_canceled':
                return this.onSubscriptionCanceled(event);
            case 'payment_failed':
                return this.onPaymentFailed(event);
            default:
                return Promise.resolve({ outcome: 'ignored' });
        }
    }

    /**
     * Status changes only touch the record when they are about the member's current subscription.
     * Events for a subscription that was replaced, or for free access, must not undo what replaced it.
     */
    private async currentRecordFor(subscriptionId: string | undefined) {
        return subscriptionId ? this.subscriptionRepo.findByGatewaySubscriptionId(subscriptionId) : null;
    }

    private static notCurrent(): HandledEvent {
        return { outcome: 'ignored', reason: 'not_current', note: "Not the member's current subscription in FitVibe." };
    }

    /**
     * A paid invoice makes its subscription the member's current one. A different subscription the
     * member still had running is canceled, so nobody pays for two plans.
     */
    private async onPaymentSucceeded(event: WebhookEventPayload): Promise<HandledEvent> {
        const { customerId, subscriptionId, planId, periodStart, periodEnd, cancelAtPeriodEnd } = event;

        let targetUserId = event.userId;
        if (!targetUserId && subscriptionId) {
            const existingSub = await this.subscriptionRepo.findByGatewaySubscriptionId(subscriptionId);
            targetUserId = existingSub?.userId?.toString();
        }
        if (!targetUserId || !Types.ObjectId.isValid(targetUserId)) {
            return { outcome: 'ignored', reason: 'no_account', note: 'No FitVibe account is linked to this subscription.' };
        }
        if (!(await this.userRepo.findById(targetUserId))) {
            return { outcome: 'ignored', userId: targetUserId, reason: 'account_deleted', note: 'The FitVibe account for this subscription no longer exists.' };
        }

        let note: string | undefined;
        let reason: HandledEvent['reason'];
        const current = await this.subscriptionRepo.findByUserId(targetUserId);
        const currentId = current?.gatewaySubscriptionId || current?.stripeSubscriptionId;
        if (current && currentId && subscriptionId && currentId !== subscriptionId && current.gateway !== FREE_ACCESS_GATEWAY && LIVE_STATUSES.includes(current.status)) {
            try {
                await this.paymentGateway.cancelNow(currentId);
                reason = 'replaced_previous';
                note = `Replaced the member's previous subscription ${currentId}, which was canceled so they don't pay twice.`;
            } catch (error: any) {
                reason = 'replace_failed';
                note = `The member's previous subscription ${currentId} could not be canceled (${error?.message}). Cancel it with the payment provider.`;
                console.error(`[SubscriptionService] ${note}`);
            }
        }

        const activePlan = planId || 'professional';
        await this.subscriptionRepo.upsertByUserId(targetUserId, {
            userId: new Types.ObjectId(targetUserId) as any,
            gateway: this.paymentGateway.name,
            gatewayCustomerId: customerId || current?.gatewayCustomerId || '',
            gatewaySubscriptionId: subscriptionId,
            stripeCustomerId: customerId || current?.stripeCustomerId || '',
            stripeSubscriptionId: subscriptionId,
            tier: activePlan,
            status: 'active',
            currentPeriodStart: periodStart || new Date(),
            currentPeriodEnd: periodEnd || new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
            cancelAtPeriodEnd: cancelAtPeriodEnd || false,
        });

        await this.userRepo.update(targetUserId, {
            subscriptionTier: activePlan,
            subscriptionStatus: 'active',
        });

        console.log(`[SubscriptionService] Activated ${activePlan} tier for user ${targetUserId}`);
        return { outcome: 'applied', userId: targetUserId, reason, note };
    }

    private async onSubscriptionUpdated(event: WebhookEventPayload): Promise<HandledEvent> {
        const { subscriptionId, planId, status, periodStart, periodEnd, cancelAtPeriodEnd } = event;
        const subDoc = await this.currentRecordFor(subscriptionId);
        if (!subDoc) return SubscriptionService.notCurrent();

        const targetUserId = subDoc.userId.toString();
        const isStillActive = status === 'active' || status === 'trialing';
        // A canceled record keeps the plan it was for, so admins can see what ended.
        const targetTier = planId || subDoc.tier;

        await this.subscriptionRepo.update(subDoc._id!, {
            status: status || subDoc.status,
            tier: targetTier,
            currentPeriodStart: periodStart || subDoc.currentPeriodStart,
            currentPeriodEnd: periodEnd || subDoc.currentPeriodEnd,
            cancelAtPeriodEnd: cancelAtPeriodEnd !== undefined ? cancelAtPeriodEnd : subDoc.cancelAtPeriodEnd,
        });

        if (isStillActive) {
            await this.userRepo.update(targetUserId, {
                subscriptionTier: targetTier,
                subscriptionStatus: 'active',
            });
        } else if (status === 'canceled') {
            await this.userRepo.update(targetUserId, {
                subscriptionTier: 'standard',
                subscriptionStatus: 'active',
            });
        }

        console.log(`[SubscriptionService] Updated subscription status to ${status} for user ${targetUserId}`);
        return { outcome: 'applied', userId: targetUserId };
    }

    private async onSubscriptionCanceled(event: WebhookEventPayload): Promise<HandledEvent> {
        const subDoc = await this.currentRecordFor(event.subscriptionId);
        if (!subDoc) return SubscriptionService.notCurrent();

        const targetUserId = subDoc.userId.toString();
        await this.subscriptionRepo.update(subDoc._id!, {
            status: 'canceled',
            cancelAtPeriodEnd: true,
        });
        await this.userRepo.update(targetUserId, {
            subscriptionTier: 'standard',
            subscriptionStatus: 'active',
        });

        console.log(`[SubscriptionService] Reverted user ${targetUserId} to standard tier upon cancellation`);
        return { outcome: 'applied', userId: targetUserId };
    }

    private async onPaymentFailed(event: WebhookEventPayload): Promise<HandledEvent> {
        const subDoc = await this.currentRecordFor(event.subscriptionId);
        if (!subDoc) return SubscriptionService.notCurrent();

        const targetUserId = subDoc.userId.toString();
        // The first payment, at checkout: the member never had the plan, so there is nothing overdue.
        if (subDoc.status === 'incomplete') {
            return { outcome: 'applied', userId: targetUserId, reason: 'checkout_failed', note: 'The first payment at checkout failed; the member has not started this plan.' };
        }

        await this.subscriptionRepo.update(subDoc._id!, { status: 'past_due' });
        await this.userRepo.update(targetUserId, { subscriptionStatus: 'past_due' });
        console.warn(`[SubscriptionService] Payment failed for user ${targetUserId}`);
        return { outcome: 'applied', userId: targetUserId };
    }
}
