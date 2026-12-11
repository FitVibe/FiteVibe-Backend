import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import 'dotenv/config';

if (!getApps().length) {
    initializeApp({
        credential: cert({
            projectId: process.env.FIREBASE_PROJECT_ID,
            clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
            privateKey: process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n'),
        }),
    });
}

export async function sendPushNotification(
    fcmToken: string,
    title: string,
    body: string,
    data: Record<string, string> = {}
): Promise<boolean> {
    try {
        await getMessaging().send({
            token: fcmToken,
            notification: { title, body },
            data,
            android: { priority: 'high' },
            apns: {
                payload: {
                    aps: { sound: 'default' }
                }
            }
        });
        console.log(`[FCM] Notification sent to token: ${fcmToken.substring(0, 20)}...`);
        return true;
    } catch (err) {
        console.error('[FCM] Failed to send notification:', err);
        return false;
    }
}

export interface PushMessage {
    token: string;
    title: string;
    body: string;
    data?: Record<string, string>;
}

export interface PushBatchResult {
    sent: number;
    failed: number;
    /** Tokens Firebase no longer knows (app removed, or a new phone): safe to forget. */
    staleTokens: string[];
}

export type PushSender = (messages: PushMessage[]) => Promise<PushBatchResult>;

const STALE_TOKEN_CODES = new Set(['messaging/registration-token-not-registered', 'messaging/invalid-registration-token']);
const FCM_BATCH = 500;

/** Sends many pushes, 500 per request (Firebase's limit). A request that fails counts all its pushes as failed. */
export const sendPushBatch: PushSender = async (messages) => {
    const result: PushBatchResult = { sent: 0, failed: 0, staleTokens: [] };
    for (let i = 0; i < messages.length; i += FCM_BATCH) {
        const chunk = messages.slice(i, i + FCM_BATCH);
        try {
            const response = await getMessaging().sendEach(
                chunk.map((m) => ({
                    token: m.token,
                    notification: { title: m.title, body: m.body },
                    data: m.data ?? {},
                    android: { priority: 'high' as const },
                    apns: { payload: { aps: { sound: 'default' } } },
                })),
            );
            result.sent += response.successCount;
            result.failed += response.failureCount;
            response.responses.forEach((r, index) => {
                if (!r.success && r.error && STALE_TOKEN_CODES.has(r.error.code)) result.staleTokens.push(chunk[index].token);
            });
        } catch (err) {
            console.error('[FCM] Batch send failed:', err);
            result.failed += chunk.length;
        }
    }
    return result;
};
