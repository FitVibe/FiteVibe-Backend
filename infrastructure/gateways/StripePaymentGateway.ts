import { stripe, STRIPE_WEBHOOK_SECRET, STRIPE_PUBLISHABLE_KEY, STRIPE_TEST_MODE } from "@/infrastructure/stripe/stripeClient";
import { GatewayError, IPaymentGateway, InitPaymentParams, InitPaymentResult, PeriodEndChange, WebhookEventPayload } from "@/domain/gateways/IPaymentGateway";
import { PLANS } from "@/domain/constants/PlanConstants";
import { SubscriptionTier } from "@/domain/entities/SubscriptionEntity";

export class StripePaymentGateway implements IPaymentGateway {
    public readonly name = 'stripe';
    private productCache: Map<string, string> = new Map();

    /**
     * Resolves an existing Stripe Product or creates one dynamically in Test Mode.
     */
    private async getOrCreateProduct(planId: string, planName: string): Promise<string> {
        if (this.productCache.has(planId)) {
            return this.productCache.get(planId)!;
        }

        const expectedName = `FitVibe ${planName} Membership`;
        const products = await stripe.products.list({ limit: 20, active: true });
        const existing = products.data.find(p => p.metadata?.planId === planId || p.name === expectedName);

        if (existing) {
            this.productCache.set(planId, existing.id);
            return existing.id;
        }

        const created = await stripe.products.create({
            name: expectedName,
            metadata: { planId },
        });

        this.productCache.set(planId, created.id);
        return created.id;
    }

    /**
     * Initializes a Stripe in-app subscription for mobile PaymentSheet.
     */
    public async initPayment(params: InitPaymentParams): Promise<InitPaymentResult> {
        const { userId, userEmail, userName, planId, planName, amountInCents, existingCustomerId } = params;

        // 1. Get or create Stripe Customer
        let customerId = existingCustomerId;
        if (!customerId) {
            const customer = await stripe.customers.create({
                email: userEmail,
                name: userName,
                metadata: {
                    userId,
                },
            });
            customerId = customer.id;
        }

        // 2. Generate Ephemeral Key for mobile PaymentSheet
        const ephemeralKey = await stripe.ephemeralKeys.create(
            { customer: customerId },
            { apiVersion: '2024-06-20' as any }
        );

        // 3. Resolve configured Stripe Price ID or fallback to dynamic price_data with product ID
        const plan = PLANS[planId];
        const envPriceKey = plan?.stripePriceEnvKey ? process.env[plan.stripePriceEnvKey] : undefined;

        let priceItem: any;
        if (envPriceKey) {
            priceItem = { price: envPriceKey };
        } else {
            const productId = await this.getOrCreateProduct(planId, planName);
            priceItem = {
                price_data: {
                    currency: 'usd',
                    product: productId,
                    recurring: {
                        interval: 'month',
                    },
                    unit_amount: amountInCents,
                },
            };
        }

        // 4. Create incomplete Subscription expanding payment_intent for native sheet
        const subscription = await stripe.subscriptions.create({
            customer: customerId,
            items: [priceItem],
            payment_behavior: 'default_incomplete',
            payment_settings: {
                save_default_payment_method: 'on_subscription',
            },
            expand: ['latest_invoice.payment_intent'],
            metadata: {
                userId,
                planId,
            },
        });

        const invoice = subscription.latest_invoice as any;
        const paymentIntent = invoice?.payment_intent;

        if (!paymentIntent || !paymentIntent.client_secret) {
            throw new Error('[StripePaymentGateway] Failed to generate payment intent client secret');
        }

        return {
            gateway: this.name,
            customerId: customerId,
            subscriptionId: subscription.id,
            clientPayload: {
                paymentIntentClientSecret: paymentIntent.client_secret,
                customerEphemeralKeySecret: ephemeralKey.secret || '',
                customerId: customerId,
                publishableKey: STRIPE_PUBLISHABLE_KEY,
            },
        };
    }

    public async cancelNow(externalSubscriptionId: string): Promise<'canceled' | 'gone'> {
        try {
            await stripe.subscriptions.cancel(externalSubscriptionId);
            return 'canceled';
        } catch (err: any) {
            if (await this.isGone(externalSubscriptionId, err)) return 'gone';
            console.warn('[StripePaymentGateway] Stripe refused to cancel', externalSubscriptionId, err?.message);
            throw new GatewayError(err?.message || 'Stripe refused the cancellation', 'refused');
        }
    }

    public async setCancelAtPeriodEnd(externalSubscriptionId: string, cancel: boolean): Promise<PeriodEndChange> {
        try {
            const sub: any = await stripe.subscriptions.update(externalSubscriptionId, { cancel_at_period_end: cancel });
            const end = periodOf(sub).end;
            return { cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end), currentPeriodEnd: end, status: sub.status };
        } catch (err: any) {
            if (await this.isGone(externalSubscriptionId, err)) {
                throw new GatewayError('Stripe no longer has this subscription running', 'gone');
            }
            console.warn('[StripePaymentGateway] Stripe refused to change', externalSubscriptionId, err?.message);
            throw new GatewayError(err?.message || 'Stripe refused the change', 'refused');
        }
    }

    public dashboardUrl(kind: 'subscription' | 'event', externalId: string): string | undefined {
        if (!externalId) return undefined;
        const base = `https://dashboard.stripe.com/${STRIPE_TEST_MODE ? 'test/' : ''}`;
        return `${base}${kind === 'subscription' ? 'subscriptions' : 'events'}/${encodeURIComponent(externalId)}`;
    }

    /** True when Stripe has nothing running under this id: unknown, canceled, or a checkout that expired unpaid. */
    private async isGone(externalSubscriptionId: string, err: any): Promise<boolean> {
        if (err?.code === 'resource_missing') return true;
        try {
            const sub = await stripe.subscriptions.retrieve(externalSubscriptionId);
            return sub.status === 'canceled' || sub.status === 'incomplete_expired';
        } catch (lookupErr: any) {
            return lookupErr?.code === 'resource_missing';
        }
    }

    /**
     * The card or bank's reason for a failed invoice payment. Webhook invoices from newer Stripe API
     * versions no longer carry the payment intent, so the invoice is read back with it. Best effort.
     */
    private async paymentFailureMessage(invoice: any): Promise<string | undefined> {
        try {
            let intent = invoice.payment_intent;
            if (!intent || typeof intent === 'string') {
                const full: any = await stripe.invoices.retrieve(invoice.id, { expand: ['payment_intent'] } as any);
                intent = full.payment_intent;
            }
            const error = intent && typeof intent === 'object' ? intent.last_payment_error : undefined;
            return error ? String(error.message || error.decline_code || error.code).slice(0, 300) : undefined;
        } catch (err: any) {
            console.warn('[StripePaymentGateway] Could not read why invoice payment failed:', err?.message);
            return undefined;
        }
    }

    /**
     * Verifies Stripe webhook cryptographic signature and normalizes into domain WebhookEventPayload.
     */
    public async verifyAndParseWebhook(
        rawBody: Buffer | string | any,
        signature: string,
        headers?: Record<string, any>
    ): Promise<WebhookEventPayload> {
        let event: any;

        try {
            event = stripe.webhooks.constructEvent(
                rawBody as any,
                signature,
                STRIPE_WEBHOOK_SECRET
            );
        } catch (err: any) {
            console.error('[StripePaymentGateway] Webhook signature verification failed:', err.message);
            throw new Error(`[StripePaymentGateway] Invalid signature: ${err.message}`);
        }

        const meta = {
            eventId: event.id as string,
            rawType: event.type as string,
            occurredAt: event.created ? new Date(event.created * 1000) : new Date(),
        };

        switch (event.type) {
            case 'invoice.payment_succeeded': {
                const invoice = event.data.object;
                const subscriptionId =
                    (typeof invoice.subscription === 'string' ? invoice.subscription : invoice.subscription?.id) ||
                    invoice.parent?.subscription_details?.subscription ||
                    invoice.lines?.data?.[0]?.parent?.subscription_item_details?.subscription;
                const customerId = typeof invoice.customer === 'string' ? invoice.customer : invoice.customer?.id;

                let userId: string | undefined =
                    invoice.parent?.subscription_details?.metadata?.userId ||
                    invoice.lines?.data?.[0]?.metadata?.userId ||
                    invoice.metadata?.userId;
                let planId: SubscriptionTier | undefined =
                    (invoice.parent?.subscription_details?.metadata?.planId as SubscriptionTier) ||
                    (invoice.lines?.data?.[0]?.metadata?.planId as SubscriptionTier) ||
                    (invoice.metadata?.planId as SubscriptionTier) ||
                    'professional';
                // The subscription period this invoice pays for is on its line. The invoice's own period_start/end
                // is the billing moment on a first invoice, which would put the renewal date on the payment date.
                const linePeriod = invoice.lines?.data?.[0]?.period;
                let periodStart: Date | undefined = toDate(linePeriod?.start ?? invoice.period_start);
                let periodEnd: Date | undefined = toDate(linePeriod?.end ?? invoice.period_end);
                let cancelAtPeriodEnd = false;

                if (subscriptionId && !userId) {
                    try {
                        const stripeSub = await stripe.subscriptions.retrieve(subscriptionId);
                        userId = stripeSub.metadata?.userId;
                        planId = (stripeSub.metadata?.planId as SubscriptionTier) || planId || 'professional';
                        const period = periodOf(stripeSub);
                        periodStart = period.start || periodStart || new Date();
                        periodEnd = period.end || periodEnd || new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
                        cancelAtPeriodEnd = stripeSub.cancel_at_period_end || false;
                    } catch (e: any) {
                        console.warn('[StripePaymentGateway] Could not retrieve subscription during invoice success:', e.message);
                    }
                }

                return {
                    ...meta,
                    ...invoiceFigures(invoice, invoice.amount_paid),
                    eventType: 'payment_succeeded',
                    userId,
                    customerId,
                    subscriptionId,
                    planId,
                    status: 'active',
                    periodStart,
                    periodEnd,
                    cancelAtPeriodEnd,
                    rawEvent: event,
                };
            }

            case 'customer.subscription.updated': {
                const subscription = event.data.object;
                const userId = subscription.metadata?.userId;
                const planId = (subscription.metadata?.planId as SubscriptionTier) || 'professional';
                const status = subscription.status;
                const customerId = typeof subscription.customer === 'string' ? subscription.customer : subscription.customer?.id;

                const { start: periodStart, end: periodEnd } = periodOf(subscription);

                return {
                    ...meta,
                    eventType: 'subscription_updated',
                    userId,
                    customerId,
                    subscriptionId: subscription.id,
                    planId,
                    status: status as any,
                    periodStart,
                    periodEnd,
                    cancelAtPeriodEnd: subscription.cancel_at_period_end || false,
                    rawEvent: event,
                };
            }

            case 'customer.subscription.deleted': {
                const subscription = event.data.object;
                const customerId = typeof subscription.customer === 'string' ? subscription.customer : subscription.customer?.id;
                return {
                    ...meta,
                    eventType: 'subscription_canceled',
                    userId: subscription.metadata?.userId,
                    customerId,
                    subscriptionId: subscription.id,
                    status: 'canceled',
                    cancelAtPeriodEnd: true,
                    rawEvent: event,
                };
            }

            case 'invoice.payment_failed': {
                const invoice = event.data.object;
                const subscriptionId =
                    (typeof invoice.subscription === 'string' ? invoice.subscription : invoice.subscription?.id) ||
                    invoice.parent?.subscription_details?.subscription;
                const customerId = typeof invoice.customer === 'string' ? invoice.customer : invoice.customer?.id;
                return {
                    ...meta,
                    ...invoiceFigures(invoice, invoice.amount_due),
                    eventType: 'payment_failed',
                    customerId,
                    subscriptionId,
                    status: 'past_due',
                    failureMessage: await this.paymentFailureMessage(invoice),
                    attemptCount: typeof invoice.attempt_count === 'number' ? invoice.attempt_count : undefined,
                    nextAttemptAt: toDate(invoice.next_payment_attempt),
                    rawEvent: event,
                };
            }

            default:
                return {
                    ...meta,
                    eventType: 'other',
                    rawEvent: event,
                };
        }
    }
}

const toDate = (seconds: unknown): Date | undefined =>
    typeof seconds === 'number' && seconds > 0 ? new Date(seconds * 1000) : undefined;

/** A subscription's current period. Newer Stripe API versions keep it on the subscription items. */
function periodOf(sub: any): { start?: Date; end?: Date } {
    const item = sub?.items?.data?.[0];
    return {
        start: toDate(sub?.current_period_start ?? item?.current_period_start),
        end: toDate(sub?.current_period_end ?? item?.current_period_end),
    };
}

function invoiceFigures(invoice: any, amount: unknown) {
    return {
        amount: typeof amount === 'number' ? amount : undefined,
        currency: typeof invoice.currency === 'string' ? invoice.currency : undefined,
        billingReason: typeof invoice.billing_reason === 'string' ? invoice.billing_reason : undefined,
    };
}
