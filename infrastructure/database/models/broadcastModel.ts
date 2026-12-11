import { Schema, Types, model } from 'mongoose';

/**
 * A message an admin sent to a group of members: what it said, who it was for, and how delivery went.
 * Each recipient also gets an 'announcement' in their in-app notifications; members with a phone
 * registered get it as a push too.
 */
export const BROADCAST_ACCOUNT_TYPES = ['all', 'client', 'coach'] as const;
export type BroadcastAccountType = (typeof BROADCAST_ACCOUNT_TYPES)[number];

export const BROADCAST_LANGUAGES = ['all', 'en', 'ar'] as const;
export type BroadcastLanguage = (typeof BROADCAST_LANGUAGES)[number];

/** sending: in progress. sent: done (some pushes may have failed). interrupted: the server stopped mid-way. failed: an error stopped it. */
export const BROADCAST_STATUSES = ['sending', 'sent', 'interrupted', 'failed'] as const;
export type BroadcastStatus = (typeof BROADCAST_STATUSES)[number];

export interface BroadcastMessage {
    title: string;
    body: string;
}

export interface BroadcastAudience {
    accountType: BroadcastAccountType;
    /** Plans, for members only; empty means every plan. */
    tiers: string[];
    language: BroadcastLanguage;
}

export interface BroadcastCounts {
    /** Accounts that got it in their in-app notifications. */
    recipients: number;
    /** Of those, accounts with a phone registered for push. */
    withDevice: number;
    pushed: number;
    failed: number;
    /** Phones Firebase no longer knows; their registration was removed. */
    staleDevices: number;
}

export interface BroadcastEntity {
    _id?: Types.ObjectId;
    messages: { en?: BroadcastMessage; ar?: BroadcastMessage };
    audience: BroadcastAudience;
    status: BroadcastStatus;
    /** How many accounts matched when it was sent. */
    expected: number;
    counts: BroadcastCounts;
    sentBy: Types.ObjectId;
    /** Same admin, same message, same people: used to refuse an accidental second send. */
    fingerprint: string;
    finishedAt?: Date;
    error?: string;
    createdAt?: Date;
    updatedAt?: Date;
}

const messageSchema = new Schema<BroadcastMessage>(
    {
        title: { type: String, required: true },
        body: { type: String, required: true },
    },
    { _id: false },
);

const broadcastSchema = new Schema<BroadcastEntity>(
    {
        messages: {
            en: { type: messageSchema, required: false },
            ar: { type: messageSchema, required: false },
        },
        audience: {
            accountType: { type: String, required: true, enum: BROADCAST_ACCOUNT_TYPES },
            tiers: { type: [String], default: [] },
            language: { type: String, required: true, enum: BROADCAST_LANGUAGES },
        },
        status: { type: String, required: true, enum: BROADCAST_STATUSES, default: 'sending' },
        expected: { type: Number, required: true, default: 0 },
        counts: {
            recipients: { type: Number, default: 0 },
            withDevice: { type: Number, default: 0 },
            pushed: { type: Number, default: 0 },
            failed: { type: Number, default: 0 },
            staleDevices: { type: Number, default: 0 },
        },
        sentBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        fingerprint: { type: String, required: true },
        finishedAt: { type: Date, required: false },
        error: { type: String, required: false },
    },
    { timestamps: true },
);

broadcastSchema.index({ createdAt: -1 });
broadcastSchema.index({ status: 1 });
broadcastSchema.index({ fingerprint: 1, createdAt: -1 });

const Broadcast = model<BroadcastEntity>('Broadcast', broadcastSchema);

export default Broadcast;
