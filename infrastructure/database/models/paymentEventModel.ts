import { Schema, Types, model } from 'mongoose';

export const PAYMENT_EVENT_KINDS = ['payment_succeeded', 'payment_failed', 'subscription_updated', 'subscription_canceled'] as const;
export type PaymentEventKind = (typeof PAYMENT_EVENT_KINDS)[number];

/**
 * applied: FitVibe updated the member's subscription from it.
 * ignored: it was about a subscription that is not the member's current one, or no account matched.
 * failed:  handling it threw; the gateway retries, and a retry that works replaces this outcome.
 */
export type PaymentEventOutcome = 'applied' | 'ignored' | 'failed';

/** Why an event was handled the way it was, as a code admins' screens translate. `note` keeps the details in English. */
export const PAYMENT_EVENT_REASONS = [
    'not_current',
    'no_account',
    'account_deleted',
    'replaced_previous',
    'replace_failed',
    'checkout_failed',
    'error',
] as const;
export type PaymentEventReason = (typeof PAYMENT_EVENT_REASONS)[number];

/**
 * One row per payment-gateway webhook FitVibe acts on: what happened, to whom, and what FitVibe did.
 * Deliberately short: no card, address or raw payload, only what an admin needs to follow a payment problem.
 */
export interface PaymentEventEntity {
    _id?: Types.ObjectId;
    gateway: string;
    eventId: string;
    type: string;
    kind: PaymentEventKind;
    userId?: Types.ObjectId;
    customerId?: string;
    subscriptionId?: string;
    tier?: string;
    status?: string;
    /** In the currency's smallest unit (cents). */
    amount?: number;
    currency?: string;
    billingReason?: string;
    failureMessage?: string;
    attemptCount?: number;
    nextAttemptAt?: Date;
    outcome: PaymentEventOutcome;
    reason?: PaymentEventReason;
    note?: string;
    occurredAt: Date;
    createdAt?: Date;
    updatedAt?: Date;
}

const paymentEventSchema = new Schema<PaymentEventEntity>(
    {
        gateway: { type: String, required: true },
        eventId: { type: String, required: true },
        type: { type: String, required: true },
        kind: { type: String, required: true, enum: PAYMENT_EVENT_KINDS },
        userId: { type: Schema.Types.ObjectId, ref: 'User', required: false },
        customerId: { type: String, required: false },
        subscriptionId: { type: String, required: false },
        tier: { type: String, required: false },
        status: { type: String, required: false },
        amount: { type: Number, required: false },
        currency: { type: String, required: false },
        billingReason: { type: String, required: false },
        failureMessage: { type: String, required: false },
        attemptCount: { type: Number, required: false },
        nextAttemptAt: { type: Date, required: false },
        outcome: { type: String, required: true, enum: ['applied', 'ignored', 'failed'] },
        reason: { type: String, required: false, enum: PAYMENT_EVENT_REASONS },
        note: { type: String, required: false },
        occurredAt: { type: Date, required: true },
    },
    { timestamps: true },
);

// A redelivered event is the same row.
paymentEventSchema.index({ gateway: 1, eventId: 1 }, { unique: true });
paymentEventSchema.index({ occurredAt: -1 });
paymentEventSchema.index({ kind: 1, occurredAt: -1 });
paymentEventSchema.index({ userId: 1, occurredAt: -1 });

const PaymentEvent = model<PaymentEventEntity>('PaymentEvent', paymentEventSchema);

export default PaymentEvent;
