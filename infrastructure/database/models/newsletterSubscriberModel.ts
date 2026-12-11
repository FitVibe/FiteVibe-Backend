import { Schema, Types, model } from 'mongoose';
import { SITE_LANGUAGES, SiteLanguage } from './contactMessageModel';

/**
 * An email address given in the newsletter form on the public website. One row per address:
 * signing up again only refreshes it. unsubscribed keeps the address so exports can leave it out.
 */
export const SUBSCRIBER_STATUSES = ['subscribed', 'unsubscribed'] as const;
export type SubscriberStatus = (typeof SUBSCRIBER_STATUSES)[number];

export interface NewsletterSubscriberEntity {
    _id?: Types.ObjectId;
    email: string;
    language: SiteLanguage;
    status: SubscriberStatus;
    subscribedAt: Date;
    unsubscribedAt?: Date;
    createdAt?: Date;
    updatedAt?: Date;
}

const newsletterSubscriberSchema = new Schema<NewsletterSubscriberEntity>(
    {
        email: { type: String, required: true, trim: true, lowercase: true, unique: true },
        language: { type: String, required: true, enum: SITE_LANGUAGES, default: 'en' },
        status: { type: String, required: true, enum: SUBSCRIBER_STATUSES, default: 'subscribed' },
        subscribedAt: { type: Date, required: true, default: Date.now },
        unsubscribedAt: { type: Date, required: false },
    },
    { timestamps: true },
);

newsletterSubscriberSchema.index({ status: 1, subscribedAt: -1 });

const NewsletterSubscriber = model<NewsletterSubscriberEntity>('NewsletterSubscriber', newsletterSubscriberSchema);

export default NewsletterSubscriber;
