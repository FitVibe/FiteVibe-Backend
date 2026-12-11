import { Schema, model } from 'mongoose';

/**
 * Where each background reminder job stands, so admins can see whether reminders still go out.
 * One document per job, updated when the server starts it, when its timer fires (tick),
 * and when a run finishes.
 */
export const JOB_NAMES = ['water_reminders', 'workout_reminders', 'meal_reminders'] as const;
export type JobName = (typeof JOB_NAMES)[number];

export interface JobRunStats {
    /** Members the run looked at. */
    checked: number;
    /** Pushes Firebase accepted. */
    sent: number;
    /** Pushes Firebase refused. */
    failed: number;
    /** Members passed over: no phone registered, or nothing planned for them. */
    skipped: number;
}

export interface JobStatusEntity {
    job: JobName;
    /** False when the server could not start the job (the message queue was unreachable). */
    available: boolean;
    unavailableReason?: string;
    startedAt?: Date;
    lastTickAt?: Date;
    lastRunAt?: Date;
    lastRunOk?: boolean;
    lastRunDetail?: string;
    lastStats?: JobRunStats;
    lastError?: string;
    lastErrorAt?: Date;
    updatedAt?: Date;
}

export interface JobRunEntity {
    job: JobName;
    at: Date;
    ok: boolean;
    detail?: string;
    stats?: JobRunStats;
    error?: string;
}

const statsSchema = new Schema<JobRunStats>(
    {
        checked: { type: Number, default: 0 },
        sent: { type: Number, default: 0 },
        failed: { type: Number, default: 0 },
        skipped: { type: Number, default: 0 },
    },
    { _id: false },
);

const jobStatusSchema = new Schema<JobStatusEntity>(
    {
        job: { type: String, required: true, enum: JOB_NAMES, unique: true },
        available: { type: Boolean, required: true, default: true },
        unavailableReason: { type: String, required: false },
        startedAt: { type: Date, required: false },
        lastTickAt: { type: Date, required: false },
        lastRunAt: { type: Date, required: false },
        lastRunOk: { type: Boolean, required: false },
        lastRunDetail: { type: String, required: false },
        lastStats: { type: statsSchema, required: false },
        lastError: { type: String, required: false },
        lastErrorAt: { type: Date, required: false },
    },
    { timestamps: { createdAt: false, updatedAt: true } },
);

/** Runs that did something (or failed), kept two weeks for the "last 24 hours" totals. */
const jobRunSchema = new Schema<JobRunEntity>({
    job: { type: String, required: true, enum: JOB_NAMES },
    at: { type: Date, required: true, expires: 60 * 60 * 24 * 14 },
    ok: { type: Boolean, required: true },
    detail: { type: String, required: false },
    stats: { type: statsSchema, required: false },
    error: { type: String, required: false },
});

jobRunSchema.index({ job: 1, at: -1 });

export const JobStatus = model<JobStatusEntity>('JobStatus', jobStatusSchema);
export const JobRun = model<JobRunEntity>('JobRun', jobRunSchema);
