import { JOB_NAMES, JobName, JobRun, JobRunStats, JobStatus, JobStatusEntity } from '@/infrastructure/database/models/jobStatusModel';

/**
 * Whether each automatic reminder still goes out, read from what the jobs record about themselves
 * (infrastructure/jobs/jobStatusRecorder). Schedules are in UTC and must match the Kafka producers.
 */

/** ok: ran when due. waiting: started, nothing due yet. late: a due run did not happen. failing: the last run broke. off: could not start. unknown: no record yet. */
export type ReminderHealth = 'ok' | 'waiting' | 'late' | 'failing' | 'off' | 'unknown';

type Schedule = { everyMinutes: number } | { dailyAt: string[] };

const SCHEDULES: Record<JobName, Schedule> = {
    water_reminders: { everyMinutes: 1 },
    workout_reminders: { dailyAt: ['08:00'] },
    meal_reminders: { dailyAt: ['07:00', '11:00', '15:00', '19:00'] },
};

/** How long after a due time a run may still be missing before it counts as late. */
const GRACE_MS = { interval: 3 * 60_000, daily: 15 * 60_000 };
const DAY_MS = 86_400_000;
const PROBLEMS: ReminderHealth[] = ['late', 'failing', 'off'];

export interface ReminderJobView {
    job: JobName;
    schedule: Schedule;
    health: ReminderHealth;
    available: boolean | null;
    unavailableReason: string | null;
    startedAt: Date | null;
    lastTickAt: Date | null;
    lastRunAt: Date | null;
    lastRunOk: boolean | null;
    lastRunDetail: string | null;
    lastStats: JobRunStats | null;
    lastError: string | null;
    lastErrorAt: Date | null;
    /** The run that should have happened most recently, and the next one. */
    lastDueAt: Date | null;
    nextDueAt: Date;
    last24h: { runs: number; sent: number; failed: number; errors: number };
}

function dailyTimes(schedule: { dailyAt: string[] }, dayStart: number) {
    return schedule.dailyAt.map((hm) => {
        const [h, m] = hm.split(':').map(Number);
        return dayStart + (h * 60 + m) * 60_000;
    });
}

/** The latest scheduled time at or before now, and the first one after. */
export function dueTimes(schedule: Schedule, now: Date): { last: Date | null; next: Date } {
    const t = now.getTime();
    if ('everyMinutes' in schedule) {
        const step = schedule.everyMinutes * 60_000;
        const last = Math.floor(t / step) * step;
        return { last: new Date(last), next: new Date(last + step) };
    }
    const today = Math.floor(t / DAY_MS) * DAY_MS;
    const times = [today - DAY_MS, today, today + DAY_MS].flatMap((d) => dailyTimes(schedule, d)).sort((a, b) => a - b);
    const past = times.filter((x) => x <= t);
    return { last: past.length ? new Date(past[past.length - 1]) : null, next: new Date(times.find((x) => x > t)!) };
}

export function healthOf(job: JobName, status: JobStatusEntity | null, now: Date): ReminderHealth {
    if (!status) return 'unknown';
    if (status.available === false) return 'off';
    if (status.lastRunOk === false) return 'failing';
    const schedule = SCHEDULES[job];
    const grace = 'everyMinutes' in schedule ? GRACE_MS.interval : GRACE_MS.daily;
    // The latest run that should have finished by now, leaving it the grace period to happen.
    const { last: expected } = dueTimes(schedule, new Date(now.getTime() - grace));
    const started = status.startedAt ? status.startedAt.getTime() : 0;
    // Only runs due while this server had the job running can be missing.
    if (expected && expected.getTime() > started) {
        if (!status.lastRunAt || status.lastRunAt.getTime() < expected.getTime()) return 'late';
    }
    return status.lastRunAt ? 'ok' : 'waiting';
}

export default class ReminderHealthService {
    async list(now = new Date()): Promise<ReminderJobView[]> {
        const since = new Date(now.getTime() - DAY_MS);
        const [statuses, runs] = await Promise.all([
            JobStatus.find({ job: { $in: JOB_NAMES } }).lean(),
            JobRun.aggregate([
                { $match: { at: { $gte: since } } },
                {
                    $group: {
                        _id: '$job',
                        runs: { $sum: 1 },
                        sent: { $sum: { $ifNull: ['$stats.sent', 0] } },
                        failed: { $sum: { $ifNull: ['$stats.failed', 0] } },
                        errors: { $sum: { $cond: ['$ok', 0, 1] } },
                    },
                },
            ]),
        ]);
        const byJob = new Map(statuses.map((s) => [s.job, s as JobStatusEntity]));
        const totals = new Map(runs.map((r: any) => [r._id as string, r]));

        return JOB_NAMES.map((job) => {
            const s = byJob.get(job) ?? null;
            const { last, next } = dueTimes(SCHEDULES[job], now);
            const t: any = totals.get(job);
            return {
                job,
                schedule: SCHEDULES[job],
                health: healthOf(job, s, now),
                available: s ? s.available : null,
                unavailableReason: s?.unavailableReason ?? null,
                startedAt: s?.startedAt ?? null,
                lastTickAt: s?.lastTickAt ?? null,
                lastRunAt: s?.lastRunAt ?? null,
                lastRunOk: s?.lastRunOk ?? null,
                lastRunDetail: s?.lastRunDetail ?? null,
                lastStats: s?.lastStats ?? null,
                lastError: s?.lastError ?? null,
                lastErrorAt: s?.lastErrorAt ?? null,
                lastDueAt: last,
                nextDueAt: next,
                last24h: { runs: t?.runs ?? 0, sent: t?.sent ?? 0, failed: t?.failed ?? 0, errors: t?.errors ?? 0 },
            };
        });
    }

    /** Reminder jobs that need an admin: late, failing or not running. */
    async problemCount(now = new Date()): Promise<number> {
        const statuses = await JobStatus.find({ job: { $in: JOB_NAMES } }).lean();
        const byJob = new Map(statuses.map((s) => [s.job, s as JobStatusEntity]));
        return JOB_NAMES.filter((job) => PROBLEMS.includes(healthOf(job, byJob.get(job) ?? null, now))).length;
    }
}
