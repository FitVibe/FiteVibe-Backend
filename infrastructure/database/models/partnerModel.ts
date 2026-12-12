import { Schema, Types, model } from 'mongoose';

/** A partner's logo in the landing page's Partners section, in the order admins choose. */
export interface PartnerEntity {
    _id?: Types.ObjectId;
    name: string;
    logo: string;
    /** The partner's own website, opened from their logo. */
    url?: string;
    isPublished: boolean;
    order: number;
    createdBy?: Types.ObjectId;
    createdAt?: Date;
    updatedAt?: Date;
}

const partnerSchema = new Schema<PartnerEntity>(
    {
        name: { type: String, required: true, trim: true },
        logo: { type: String, required: true },
        url: { type: String, required: false },
        isPublished: { type: Boolean, required: true, default: false },
        order: { type: Number, required: true, default: 0 },
        createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: false },
    },
    { timestamps: true },
);

partnerSchema.index({ isPublished: 1, order: 1 });
partnerSchema.index({ order: 1 });

const Partner = model<PartnerEntity>('Partner', partnerSchema);

export default Partner;
