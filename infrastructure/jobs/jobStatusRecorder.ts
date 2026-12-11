import { JobName, JobRun, JobRunStats, JobStatus } from '@/infrastructure/database/models/jobStatusModel';

/**
 * What the reminder jobs report about themselves, for the admin's reminder health screen.
 * Recording never throws: a failed write must not stop reminders from going out.
 */

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 500);

async function safely(what: string, write: () => Promise<unknown>) {
    try {
        await write();
    } catch (err) {
        console.warn(`[JobStatus] could not record ${what}:`, errorText(err));
    }
}

/** The server started the job and its timer. */
export function jobStarted(job: JobName) {
    return safely(`${job} start`, () =>
        JobStatus.updateOne(
            { job },
            { $set: { available: true, startedAt: new Date() }, $unset: { unavailableReason: 1 } },
            { upsert: true },
        ),
    );
}

/** The server could not start the job, so no reminders of this kind go out. */
export function jobUnavailable(job: JobName, reason: unknown) {
    return safely(`${job} unavailable`, () =>
        JobStatus.updateOne(
            { job },
            { $set: { available: false, unavailableReason: errorText(reason), startedAt: new Date() } },
            { upsert: true },
        ),
    );
}

/** The job's timer fired and handed the work to the queue. */
export function jobTicked(job: JobName) {
    return safely(`${job} tick`, () => JobStatus.updateOne({ job }, { $set: { lastTickAt: new Date() } }, { upsert: true }));
}

/** A run finished. Runs that did nothing are not kept in the run history. */
export function jobRan(job: JobName, stats: JobRunStats, detail?: string) {
    const at = new Date();
    return safely(`${job} run`, async () => {
        await JobStatus.updateOne(
            { job },
            { $set: { lastRunAt: at, lastRunOk: true, lastStats: stats, ...(detail ? { lastRunDetail: detail } : {}) } },
            { upsert: true },
        );
        if (stats.checked > 0 || stats.sent > 0 || stats.failed > 0) await JobRun.create({ job, at, ok: true, detail, stats });
    });
}

/** A run (or the timer handing it over) stopped with an error. */
export function jobFailed(job: JobName, error: unknown, detail?: string) {
    const at = new Date();
    const message = errorText(error);
    return safely(`${job} failure`, async () => {
        await JobStatus.updateOne(
            { job },
            { $set: { lastRunAt: at, lastRunOk: false, lastError: message, lastErrorAt: at, ...(detail ? { lastRunDetail: detail } : {}) } },
            { upsert: true },
        );
        await JobRun.create({ job, at, ok: false, detail, error: message });
    });
}
