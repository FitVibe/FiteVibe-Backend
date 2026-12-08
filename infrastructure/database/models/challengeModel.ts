import { Schema, model } from 'mongoose';
import { ChallengeEntity } from '@/domain/entities/ChallengeEntity';

const challengeTaskSchema = new Schema({
    dayNumber: { type: Number, required: true },
    taskType: {
        type: String,
        required: true,
        enum: ['workout', 'nutrition', 'hydration', 'mindset'],
    },
    title: { type: String, required: true },
    description: { type: String, required: false },
    workoutId: { type: Schema.Types.ObjectId, ref: 'Workout', required: false },
    mealId: { type: Schema.Types.ObjectId, ref: 'Meal', required: false },
    targetPoints: { type: Number, required: true, default: 20 },
}, { _id: false });

/** Drafts may be incomplete; these fields become required once a challenge is published. */
function requiredWhenPublished(this: { isPublished?: boolean }) {
    return Boolean(this.isPublished);
}

export const challengeSchema = new Schema<ChallengeEntity>({
    createdBy: {
        type: Schema.Types.ObjectId,
        ref: 'User',
        required: true,
    },
    title: {
        type: String,
        required: true,
    },
    description: {
        type: String,
        required: requiredWhenPublished,
    },
    image: {
        type: String,
        required: requiredWhenPublished,
    },
    bannerImage: {
        type: String,
        required: requiredWhenPublished,
    },
    accessType: {
        type: String,
        required: true,
        enum: ['free', 'premium'],
        default: 'free',
    },
    categories: [{
        type: String,
        enum: ['workout', 'nutrition', 'hydration', 'mindset'],
    }],
    durationDays: {
        type: Number,
        required: requiredWhenPublished,
    },
    period: {
        startDate: { type: Date, required: requiredWhenPublished },
        endDate: { type: Date, required: requiredWhenPublished },
    },
    isPublished: {
        type: Boolean,
        required: true,
        default: false,
    },
    challengeType: {
        type: String,
        required: true,
        enum: ['type1_system_daily_tasks', 'type2_coach_custom_tasks'],
        default: 'type1_system_daily_tasks',
    },
    dailyTasks: [challengeTaskSchema],
    participantsCount: {
        type: Number,
        required: true,
        default: 0,
    },
    // Set when archived: hidden from the app and from the default lists. Always unpublished.
    archivedAt: {
        type: Date,
        required: false,
    },
}, { timestamps: true });

const Challenge = model<ChallengeEntity>('Challenge', challengeSchema);

export default Challenge;
