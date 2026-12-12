import { Schema, Types, model } from 'mongoose';

/**
 * What a coach shows about themselves on the public website: their page and their card in the
 * landing page's Coaches section. The coach writes it in the web workspace and decides when it
 * goes live; admins choose the order and can take any profile off the website.
 *
 * Headline and bio may be written in English, Arabic or both; the website shows the visitor's
 * language first and falls back to the other one.
 */
export const COACH_SPECIALITIES = ['training', 'nutrition', 'both'] as const;
export type CoachSpeciality = (typeof COACH_SPECIALITIES)[number];

export const COACH_SOCIALS = ['instagram', 'facebook', 'youtube', 'tiktok', 'website'] as const;
export type CoachSocial = (typeof COACH_SOCIALS)[number];

export interface Bilingual {
    en?: string;
    ar?: string;
}

export interface CoachProfileEntity {
    _id?: Types.ObjectId;
    userId: Types.ObjectId;
    /** The address of the coach's page. Fixed when the profile is first saved, so links keep working. */
    slug: string;
    speciality: CoachSpeciality;
    headline?: Bilingual;
    bio?: Bilingual;
    experienceYears?: number;
    /** A portrait for the website, apart from the small photo on the account. */
    photo?: string;
    socials?: Partial<Record<CoachSocial, string>>;
    /** The coach's choice: show this profile on the website. */
    isPublished: boolean;
    /** When it first went live. */
    publishedAt?: Date;
    /** Set when an admin took the profile off the website; it stays off until an admin shows it again. */
    hiddenAt?: Date;
    hiddenBy?: Types.ObjectId;
    /** Position among the coaches on the website, chosen by admins. */
    order: number;
    createdAt?: Date;
    updatedAt?: Date;
}

const bilingual = new Schema<Bilingual>({ en: { type: String, trim: true }, ar: { type: String, trim: true } }, { _id: false });

const coachProfileSchema = new Schema<CoachProfileEntity>(
    {
        userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        slug: { type: String, required: true },
        speciality: { type: String, required: true, enum: COACH_SPECIALITIES, default: 'training' },
        headline: { type: bilingual, required: false },
        bio: { type: bilingual, required: false },
        experienceYears: { type: Number, required: false, min: 0, max: 60 },
        photo: { type: String, required: false },
        socials: {
            type: new Schema(Object.fromEntries(COACH_SOCIALS.map((s) => [s, { type: String }])), { _id: false }),
            required: false,
        },
        isPublished: { type: Boolean, required: true, default: false },
        publishedAt: { type: Date, required: false },
        hiddenAt: { type: Date, required: false },
        hiddenBy: { type: Schema.Types.ObjectId, ref: 'User', required: false },
        order: { type: Number, required: true, default: 0 },
    },
    { timestamps: true },
);

coachProfileSchema.index({ userId: 1 }, { unique: true });
coachProfileSchema.index({ slug: 1 }, { unique: true });
coachProfileSchema.index({ isPublished: 1, hiddenAt: 1, order: 1 });

const CoachProfile = model<CoachProfileEntity>('CoachProfile', coachProfileSchema);

export default CoachProfile;
