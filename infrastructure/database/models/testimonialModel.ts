import { Schema, Types, model } from 'mongoose';
import { SITE_LANGUAGES, SiteLanguage } from './contactMessageModel';

/**
 * A member's words about FitVibe, shown on the public website in the order admins choose.
 * consent records that the member agreed to have their name and words published; nothing is shown without it.
 */
export interface TestimonialEntity {
    _id?: Types.ObjectId;
    name: string;
    /** A short line under the name, such as the plan or challenge they followed. */
    detail?: string;
    quote: string;
    language: SiteLanguage;
    avatar?: string;
    consent: boolean;
    isPublished: boolean;
    order: number;
    createdBy?: Types.ObjectId;
    createdAt?: Date;
    updatedAt?: Date;
}

const testimonialSchema = new Schema<TestimonialEntity>(
    {
        name: { type: String, required: true, trim: true },
        detail: { type: String, required: false, trim: true },
        quote: { type: String, required: true },
        language: { type: String, required: true, enum: SITE_LANGUAGES, default: 'en' },
        avatar: { type: String, required: false },
        consent: { type: Boolean, required: true, default: false },
        isPublished: { type: Boolean, required: true, default: false },
        order: { type: Number, required: true, default: 0 },
        createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: false },
    },
    { timestamps: true },
);

testimonialSchema.index({ isPublished: 1, order: 1 });
testimonialSchema.index({ order: 1 });

const Testimonial = model<TestimonialEntity>('Testimonial', testimonialSchema);

export default Testimonial;
