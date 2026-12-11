import { Types } from 'mongoose';
import PaymentEvent, { PaymentEventKind, PaymentEventOutcome, PaymentEventReason } from '@/infrastructure/database/models/paymentEventModel';
import { IPaymentGateway, WebhookEventPayload } from '@/domain/gateways/IPaymentGateway';
import { ListQuery, ListResult, listResult } from '../utils/listQuery';

/** What handling a webhook event did; stored with the event. */
export interface HandledEvent {
    outcome: PaymentEventOutcome;
    userId?: string;
    reason?: PaymentEventReason;
    /** Details for people reading the database or logs, in English. */
    note?: string;
}

/** all · failed (failed payments) · payments (every payment) · changes (subscription updates and cancellations) */
export const EVENT_VIEWS = ['all', 'failed', 'payments', 'changes'] as const;
export type EventView = (typeof EVENT_VIEWS)[number];

const VIEW_KINDS: Record<EventView, PaymentEventKind[] | null> = {
    all: null,
    failed: ['payment_failed'],
    payments: ['payment_succeeded', 'payment_failed'],
    changes: ['subscription_updated', 'subscription_canceled'],
};

export interface PaymentEventItem {
    _id: string;
    kind: PaymentEventKind;
    type: string;
    outcome: PaymentEventOutcome;
    reason: PaymentEventReason | null;
    note: string | null;
    member: { _id: string; name: string; username: string } | null;
    tier: string | null;
    status: string | null;
    amount: number | null;
    currency: string | null;
    billingReason: string | null;
    failureMessage: string | null;
    attemptCount: number | null;
    nextAttemptAt: Date | null;
    subscriptionId: string | null;
    occurredAt: Date;
    dashboardUrl: string | null;
}

const withoutUndefined = <T extends Record<string, unknown>>(value: T) =>
    Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;

/** Stores the payment-gateway webhooks FitVibe acts on and reads them back for admins. */
export default class PaymentEventService {
    constructor(private readonly gateway: Pick<IPaymentGateway, 'name' | 'dashboardUrl'>) {}

    /** True when this event was already handled (applied or ignored). A failed one is handled again on redelivery. */
    async alreadyHandled(eventId: string | undefined): Promise<boolean> {
        if (!eventId) return false;
        const seen = await PaymentEvent.findOne({ gateway: this.gateway.name, eventId }).select('outcome').lean();
        return Boolean(seen && seen.outcome !== 'failed');
    }

    /** Saves the event and what handling it did. Never throws: losing a log row must not fail the webhook. */
    async record(event: WebhookEventPayload, handled: HandledEvent): Promise<void> {
        if (!event.eventId || event.eventType === 'other') return;
        const userId = handled.userId ?? event.userId;
        const row = withoutUndefined({
            type: event.rawType ?? event.eventType,
            kind: event.eventType,
            userId: userId && Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : undefined,
            customerId: event.customerId,
            subscriptionId: event.subscriptionId,
            tier: event.planId,
            status: event.status,
            amount: event.amount,
            currency: event.currency,
            billingReason: event.billingReason,
            failureMessage: event.failureMessage,
            attemptCount: event.attemptCount,
            nextAttemptAt: event.nextAttemptAt,
            outcome: handled.outcome,
            reason: handled.reason,
            note: handled.note?.slice(0, 500),
            occurredAt: event.occurredAt ?? new Date(),
        });
        try {
            await PaymentEvent.updateOne(
                { gateway: this.gateway.name, eventId: event.eventId },
                {
                    $set: row,
                    // A retry that works must not keep the failed attempt's reason or note.
                    ...(handled.note || handled.reason
                        ? {}
                        : { $unset: { note: 1, reason: 1 } }),
                },
                { upsert: true },
            );
        } catch (error) {
            console.error('[PaymentEventService] could not record', event.eventId, error);
        }
    }

    async list(q: Pick<ListQuery, 'skip' | 'limit'>, filters: { view?: EventView; userId?: string } = {}): Promise<ListResult<PaymentEventItem>> {
        const query: Record<string, unknown> = {};
        const kinds = VIEW_KINDS[filters.view ?? 'all'];
        if (kinds) query.kind = { $in: kinds };
        if (filters.userId) query.userId = new Types.ObjectId(filters.userId);

        const [rows, total] = await Promise.all([
            PaymentEvent.find(query)
                .sort({ occurredAt: -1, _id: -1 })
                .skip(q.skip)
                .limit(q.limit)
                .populate('userId', 'username first_name last_name')
                .lean(),
            PaymentEvent.countDocuments(query),
        ]);

        const items = rows.map((row: any): PaymentEventItem => {
            const user = row.userId && typeof row.userId === 'object' && row.userId.username ? row.userId : null;
            return {
                _id: String(row._id),
                kind: row.kind,
                type: row.type,
                outcome: row.outcome,
                reason: row.reason ?? null,
                note: row.note ?? null,
                member: user
                    ? {
                          _id: String(user._id),
                          name: `${user.first_name ?? ''} ${user.last_name ?? ''}`.trim() || user.username,
                          username: user.username,
                      }
                    : null,
                tier: row.tier ?? null,
                status: row.status ?? null,
                amount: typeof row.amount === 'number' ? row.amount : null,
                currency: row.currency ?? null,
                billingReason: row.billingReason ?? null,
                failureMessage: row.failureMessage ?? null,
                attemptCount: typeof row.attemptCount === 'number' ? row.attemptCount : null,
                nextAttemptAt: row.nextAttemptAt ?? null,
                subscriptionId: row.subscriptionId ?? null,
                occurredAt: row.occurredAt,
                dashboardUrl: row.gateway === this.gateway.name ? this.gateway.dashboardUrl('event', row.eventId) ?? null : null,
            };
        });
        return listResult(items, total, q);
    }
}
