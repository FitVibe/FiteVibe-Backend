import cron from 'node-cron';
import AdminSubscriptionService from '../services/AdminSubscriptionService';

/** Ends free access whose end day has passed: once at start-up, then every 15 minutes. */
export function startFreeAccessJob(subscriptions: AdminSubscriptionService): void {
    const run = async () => {
        try {
            const ended = await subscriptions.expireFreeAccess();
            if (ended > 0) console.log(`[FreeAccessJob] Ended free access for ${ended} member(s).`);
        } catch (error) {
            console.error('[FreeAccessJob] could not end free access', error);
        }
    };
    void run();
    cron.schedule('*/15 * * * *', run);
    console.log('[FreeAccessJob] Free access expiry check started.');
}
