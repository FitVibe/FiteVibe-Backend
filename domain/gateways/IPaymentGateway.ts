import { SubscriptionTier, SubscriptionStatus } from "@/domain/entities/SubscriptionEntity";

export interface InitPaymentParams {
    userId: string;
    userEmail: string;
    userName: string;
    planId: SubscriptionTier;
    planName: string;
    amountInCents: number;
    existingCustomerId?: string;
}

export interface InitPaymentResult {
    gateway: string;
    customerId: string;
    subscriptionId: string;
    /**
     * Gateway-specific payload needed by the client-side mobile SDK
     * (e.g. for Stripe: { paymentIntentClientSecret, customerEphemeralKeySecret, publishableKey },
     *  for PayPal: { orderId, approvalUrl }, etc.)
     */
    clientPayload: Record<string, any>;
}

export interface WebhookEventPayload {
    eventType: 'payment_succeeded' | 'subscription_updated' | 'subscription_canceled' | 'payment_failed' | 'other';
    /** The gateway's id for this event. A redelivery of the same event keeps it. */
    eventId?: string;
    /** The gateway's own name for the event, e.g. invoice.payment_failed. */
    rawType?: string;
    /** When the gateway says it happened. */
    occurredAt?: Date;
    /** Invoice events: the amount paid or owed, in the currency's smallest unit (cents). */
    amount?: number;
    currency?: string;
    /** Invoice events: why it was raised, e.g. subscription_create (first payment) or subscription_cycle (renewal). */
    billingReason?: string;
    /** Failed payments: the reason the bank or card gave, when the gateway shares it. */
    failureMessage?: string;
    attemptCount?: number;
    nextAttemptAt?: Date;
    userId?: string;
    customerId?: string;
    subscriptionId?: string;
    planId?: SubscriptionTier;
    status?: SubscriptionStatus;
    periodStart?: Date;
    periodEnd?: Date;
    cancelAtPeriodEnd?: boolean;
    rawEvent?: any;
}

/**
 * The gateway refused or failed a request. `gone` means it no longer has the subscription running
 * (unknown, already canceled, or an unpaid checkout that expired).
 */
export class GatewayError extends Error {
    constructor(message: string, public readonly reason: 'gone' | 'refused') {
        super(message);
    }
}

export interface PeriodEndChange {
    cancelAtPeriodEnd: boolean;
    currentPeriodEnd?: Date;
    status?: SubscriptionStatus;
}

export interface IPaymentGateway {
    readonly name: string;
    initPayment(params: InitPaymentParams): Promise<InitPaymentResult>;
    /**
     * Ends the subscription at once. Resolves 'gone' when the gateway no longer has it running,
     * so there is nothing left to stop. Throws GatewayError when the gateway refuses.
     */
    cancelNow(externalSubscriptionId: string): Promise<'canceled' | 'gone'>;
    /** Schedules (true) or withdraws (false) cancellation at the end of the paid period. Throws GatewayError. */
    setCancelAtPeriodEnd(externalSubscriptionId: string, cancel: boolean): Promise<PeriodEndChange>;
    /** A link to the subscription or event in the gateway's own dashboard, when it has one. */
    dashboardUrl(kind: 'subscription' | 'event', externalId: string): string | undefined;
    verifyAndParseWebhook(rawBody: Buffer | string | any, signature: string, headers?: Record<string, any>): Promise<WebhookEventPayload>;
}
