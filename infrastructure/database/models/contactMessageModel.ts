import { Schema, Types, model } from 'mongoose';

/**
 * A message someone sent with the contact form on the public website.
 * new: nobody has opened it yet. read: an admin opened it. archived: dealt with, kept out of the inbox.
 */
export const CONTACT_STATUSES = ['new', 'read', 'archived'] as const;
export type ContactStatus = (typeof CONTACT_STATUSES)[number];

export const SITE_LANGUAGES = ['en', 'ar'] as const;
export type SiteLanguage = (typeof SITE_LANGUAGES)[number];

export interface ContactMessageEntity {
    _id?: Types.ObjectId;
    name: string;
    email: string;
    subject: string;
    message: string;
    /** The language the website was shown in, so the reply can be written in it. */
    language: SiteLanguage;
    status: ContactStatus;
    readAt?: Date;
    createdAt?: Date;
    updatedAt?: Date;
}

const contactMessageSchema = new Schema<ContactMessageEntity>(
    {
        name: { type: String, required: true, trim: true },
        email: { type: String, required: true, trim: true, lowercase: true },
        subject: { type: String, required: true, trim: true },
        message: { type: String, required: true },
        language: { type: String, required: true, enum: SITE_LANGUAGES, default: 'en' },
        status: { type: String, required: true, enum: CONTACT_STATUSES, default: 'new' },
        readAt: { type: Date, required: false },
    },
    { timestamps: true },
);

contactMessageSchema.index({ status: 1, createdAt: -1 });
contactMessageSchema.index({ createdAt: -1 });

const ContactMessage = model<ContactMessageEntity>('ContactMessage', contactMessageSchema);

export default ContactMessage;
