import { Schema, model } from 'mongoose';
import { clientSchema } from './clientModel';
import { UserEntity } from '@/domain/entities/UserEntity';

const userSchema = new Schema<UserEntity>({
    username: {
        type: String,
        required: true,
        unique: true,
    },
    email: {
        type: String,
        required: true,
        unique: true,
    },
    password:
    {
        type: String,
        required: true,
    },
    account_type:
    {
        type: String,
        required: true,
    },
    first_name:
    {
        type: String,
        required: true,
    },
    last_name:
    {
        type: String,
        required: true,
    },
    profile_image:
    {
        type: String,
        required: false,
    },
    fcm_device_token:
    {
        type: String,
        required: false,
    },
    city:
    {
        type: String,
        required: false,
    },
    country:
    {
        type: String,
        required: false,
    },
    age:
    {
        type: Number,
        required: true,
    },
    gender:
    {
        type: String,
        required: true,
    },
    email_verified:
    {
        type: Boolean,
        required: false,
    },
    client: {
        type: clientSchema,
        required: false,
    },
    subscriptionTier: {
        type: String,
        enum: ['standard', 'professional', 'ultimate'],
        default: 'standard',
        required: true,
    },
    subscriptionStatus: {
        type: String,
        default: 'active',
        required: false,
    },
    assignedCoachId: {
        type: Schema.Types.ObjectId,
        ref: 'User',
        required: false,
    },
    // Admins can suspend any account; a suspended account cannot sign in.
    // Accounts created before this field existed have no value and count as active.
    accountStatus: {
        type: String,
        enum: ['active', 'suspended'],
        default: 'active',
        required: false,
    },
    // Coach accounts from public sign-up start as 'pending' until an admin decides.
    // Coaches created before this field existed have no value and count as approved.
    coachApproval: {
        type: String,
        enum: ['pending', 'approved', 'rejected'],
        required: false,
    },
}, {
    // createdAt / updatedAt. Older users have neither; their sign-up time is in their _id.
    timestamps: true,
});

// Never send the password hash to a client: strip it whenever a user document
// is serialised (res.json, JSON.stringify) or converted with toObject().
const hidePassword = (_doc: unknown, ret: Record<string, any>) => {
    delete ret.password;
    return ret;
};
userSchema.set('toJSON', { transform: hidePassword });
userSchema.set('toObject', { transform: hidePassword });

const User = model<UserEntity>('User', userSchema);

export default User;