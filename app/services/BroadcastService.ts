import { createHash } from 'crypto';
import { PipelineStage, Types } from 'mongoose';
import Broadcast, {
    BROADCAST_ACCOUNT_TYPES,
    BROADCAST_LANGUAGES,
    BroadcastAudience,
    BroadcastEntity,
    BroadcastMessage,
} from '@/infrastructure/database/models/broadcastModel';
import Notification from '@/infrastructure/database/models/notificationModel';
import User from '@/infrastructure/database/models/userModel';
import { PushMessage, PushSender } from '@/infrastructure/firebase/firebaseAdmin';
import AuditService from './AuditService';
import { approvedCoach, notSuspended } from './AdminUserService';
import { HttpError } from '../utils/httpError';
import { ListQuery, ListResult, listResult } from '../utils/listQuery';
import { FieldErrors, oneOf, text } from '../utils/validate';

type Actor = { _id: Types.ObjectId | string };
type Lang = 'en' | 'ar';

const TIERS = ['standard', 'professional', 'ultimate'] as const;
const LANGS: Lang[] = ['en', 'ar'];
export const TITLE_MAX = 80;
export const BODY_MAX = 500;
const BATCH = 500;
const DUPLICATE_WINDOW_MS = 2 * 60_000;
/** A send that has not moved for this long was cut off (the server stopped). */
const STALLED_MS = 5 * 60_000;

export interface BroadcastInput {
    audience: BroadcastAudience;
    messages: { en?: BroadcastMessage; ar?: BroadcastMessage };
}

export interface AudienceCount {
    recipients: number;
    withDevice: number;
    byLanguage: Record<Lang, number>;
}

export interface BroadcastView extends Omit<BroadcastEntity, '_id' | 'sentBy' | 'fingerprint'> {
    _id: string;
    sentBy: { _id: string; name: string } | null;
}

/**
 * Admin messages to a group of accounts. Everyone in the group gets an 'announcement' in their in-app
 * notifications, in their app language when both versions are written; those with a phone registered
 * also get a push. Sending runs in the background; the history shows how far it got.
 */
export default class BroadcastService {
    private delivering = new Set<Promise<void>>();

    constructor(
        private readonly audit: AuditService,
        private readonly push: PushSender,
    ) {}

    /** How many accounts a message would reach, before it is sent. */
    async audience(body: Record<string, unknown>): Promise<AudienceCount> {
        const e = new FieldErrors();
        const audience = this.parseAudience(e, body);
        e.throwIfAny();
        return this.count(audience);
    }

    async send(actor: Actor, body: Record<string, unknown>): Promise<BroadcastView> {
        const input = this.parse(body);
        const fingerprint = createHash('sha1').update(JSON.stringify(input)).digest('hex');
        const recent = await Broadcast.exists({
            fingerprint,
            sentBy: new Types.ObjectId(String(actor._id)),
            createdAt: { $gte: new Date(Date.now() - DUPLICATE_WINDOW_MS) },
        });
        if (recent) throw new HttpError(409, 'duplicate_broadcast', 'You sent this message to the same people a moment ago.');

        const { recipients } = await this.count(input.audience);
        if (recipients === 0) throw new HttpError(409, 'no_recipients', 'No one matches these choices.');

        const broadcast = await Broadcast.create({
            ...input,
            fingerprint,
            status: 'sending',
            expected: recipients,
            sentBy: new Types.ObjectId(String(actor._id)),
        });
        await this.audit.record({
            actorId: actor._id,
            action: 'notification.broadcast_sent',
            targetType: 'broadcast',
            targetId: broadcast._id,
            targetLabel: (input.messages.en ?? input.messages.ar)!.title,
            changes: { recipients: { from: null, to: recipients } },
        });

        const delivery = this.deliver(broadcast.toObject());
        this.delivering.add(delivery);
        void delivery.finally(() => this.delivering.delete(delivery));
        return this.view(broadcast.toObject(), actor);
    }

    /** Resolves once every send started by this server has finished (used by tests and shutdown). */
    async settled(): Promise<void> {
        await Promise.all([...this.delivering]);
    }

    async list(q: Pick<ListQuery, 'skip' | 'limit'>): Promise<ListResult<BroadcastView>> {
        await this.markStalled();
        const [rows, total] = await Promise.all([
            Broadcast.find().sort({ createdAt: -1 }).skip(q.skip).limit(q.limit).populate('sentBy', 'username first_name last_name').lean(),
            Broadcast.countDocuments(),
        ]);
        return listResult(rows.map((r: any) => this.view(r)), total, q);
    }

    async get(id: string): Promise<BroadcastView> {
        await this.markStalled();
        const row = Types.ObjectId.isValid(id) ? await Broadcast.findById(id).populate('sentBy', 'username first_name last_name').lean() : null;
        if (!row) throw new HttpError(404, 'not_found', 'This message does not exist.');
        return this.view(row);
    }

    /** Sends cut off by a restart would otherwise show "Sending" forever. */
    async markStalled(): Promise<void> {
        await Broadcast.updateMany(
            { status: 'sending', updatedAt: { $lt: new Date(Date.now() - STALLED_MS) } },
            { $set: { status: 'interrupted', finishedAt: new Date(), error: 'The server stopped before every message went out.' } },
        );
    }

    /* ── Delivery ────────────────────────────────────────────────────── */

    private async deliver(b: BroadcastEntity): Promise<void> {
        try {
            const cursor = User.aggregate([...this.audiencePipeline(b.audience), { $project: { _id: 1, lang: 1, fcm_device_token: 1 } }]).cursor({
                batchSize: BATCH,
            });
            let batch: any[] = [];
            for await (const user of cursor) {
                batch.push(user);
                if (batch.length === BATCH) {
                    await this.deliverBatch(b, batch);
                    batch = [];
                }
            }
            if (batch.length) await this.deliverBatch(b, batch);
            await Broadcast.updateOne({ _id: b._id }, { $set: { status: 'sent', finishedAt: new Date() } });
        } catch (error) {
            console.error('[BroadcastService] sending stopped', error);
            await Broadcast.updateOne(
                { _id: b._id },
                { $set: { status: 'failed', finishedAt: new Date(), error: error instanceof Error ? error.message.slice(0, 500) : 'Unknown error' } },
            ).catch(() => undefined);
        }
    }

    private async deliverBatch(b: BroadcastEntity, users: Array<{ _id: Types.ObjectId; lang: Lang; fcm_device_token?: string }>) {
        const textFor = (lang: Lang) => (b.messages[lang] ?? b.messages[lang === 'en' ? 'ar' : 'en'])!;
        const notifications = await Notification.insertMany(
            users.map((u) => ({
                recipientId: u._id,
                type: 'announcement',
                title: textFor(u.lang).title,
                body: textFor(u.lang).body,
                isRead: false,
                metadata: { broadcastId: String(b._id) },
            })),
            { ordered: false },
        );
        const notificationFor = new Map(notifications.map((n: any) => [String(n.recipientId), String(n._id)]));

        const messages: PushMessage[] = users
            .filter((u) => u.fcm_device_token)
            .map((u) => ({
                token: u.fcm_device_token!,
                ...textFor(u.lang),
                data: { type: 'announcement', broadcastId: String(b._id), notificationId: notificationFor.get(String(u._id)) ?? '' },
            }));
        const result = messages.length ? await this.push(messages) : { sent: 0, failed: 0, staleTokens: [] };
        if (result.staleTokens.length) {
            await User.updateMany({ fcm_device_token: { $in: result.staleTokens } }, { $unset: { fcm_device_token: 1 } });
        }
        await Broadcast.updateOne(
            { _id: b._id },
            {
                $inc: {
                    'counts.recipients': notifications.length,
                    'counts.withDevice': messages.length,
                    'counts.pushed': result.sent,
                    'counts.failed': result.failed,
                    'counts.staleDevices': result.staleTokens.length,
                },
            },
        );
    }

    /* ── Audience ────────────────────────────────────────────────────── */

    private async count(audience: BroadcastAudience): Promise<AudienceCount> {
        const rows: Array<{ _id: Lang; n: number; withDevice: number }> = await User.aggregate([
            ...this.audiencePipeline(audience),
            {
                $group: {
                    _id: '$lang',
                    n: { $sum: 1 },
                    withDevice: { $sum: { $cond: [{ $gt: [{ $strLenCP: { $ifNull: ['$fcm_device_token', ''] } }, 0] }, 1, 0] } },
                },
            },
        ]);
        const byLanguage: Record<Lang, number> = { en: 0, ar: 0 };
        let withDevice = 0;
        for (const r of rows) {
            byLanguage[r._id] = (byLanguage[r._id] ?? 0) + r.n;
            withDevice += r.withDevice;
        }
        return { recipients: byLanguage.en + byLanguage.ar, withDevice, byLanguage };
    }

    /** Active members and approved coaches matching the audience, each with their app language (English unless set). */
    private audiencePipeline(a: BroadcastAudience): PipelineStage[] {
        const groups: Record<string, unknown>[] = [];
        if (a.accountType !== 'coach') {
            groups.push({ account_type: 'client', ...(a.tiers.length ? { subscriptionTier: { $in: a.tiers } } : {}) });
        }
        if (a.accountType !== 'client') groups.push(approvedCoach);
        return [
            { $match: { $and: [{ $or: groups }, notSuspended] } },
            {
                $lookup: {
                    from: 'usersettings',
                    localField: '_id',
                    foreignField: 'userId',
                    as: '_settings',
                    pipeline: [{ $project: { 'preferences.language': 1 } }],
                },
            },
            { $addFields: { lang: { $ifNull: [{ $first: '$_settings.preferences.language' }, 'en'] } } },
            { $addFields: { lang: { $cond: [{ $eq: ['$lang', 'ar'] }, 'ar', 'en'] } } },
            ...(a.language === 'all' ? [] : [{ $match: { lang: a.language } }]),
            { $project: { _settings: 0 } },
        ];
    }

    /* ── Input ───────────────────────────────────────────────────────── */

    private parseAudience(e: FieldErrors, body: Record<string, unknown>): BroadcastAudience {
        const raw = (body.audience ?? {}) as Record<string, unknown>;
        const accountType = oneOf(e, 'audience.accountType', raw.accountType, BROADCAST_ACCOUNT_TYPES, { required: true }) ?? 'all';
        const language = oneOf(e, 'audience.language', raw.language, BROADCAST_LANGUAGES, { required: true }) ?? 'all';
        let tiers: string[] = [];
        if (raw.tiers !== undefined && raw.tiers !== null) {
            if (!Array.isArray(raw.tiers) || raw.tiers.some((t) => !(TIERS as readonly unknown[]).includes(t))) e.add('audience.tiers', 'invalid');
            else tiers = [...new Set(raw.tiers as string[])];
        }
        // Plans only narrow members; every plan chosen is the same as none.
        if (accountType !== 'client' || tiers.length === TIERS.length) tiers = [];
        return { accountType, language, tiers: TIERS.filter((t) => tiers.includes(t)) };
    }

    /**
     * The audience, and the message in English, Arabic or both. The audience's language decides which
     * versions are needed; for everyone, one version is enough and goes to all.
     */
    private parse(body: Record<string, unknown>): BroadcastInput {
        const e = new FieldErrors();
        const audience = this.parseAudience(e, body);
        const raw = (body.messages ?? {}) as Record<string, Record<string, unknown> | undefined>;
        const messages: BroadcastInput['messages'] = {};
        const wanted = audience.language === 'all' ? LANGS : [audience.language as Lang];

        for (const lang of wanted) {
            const m = raw[lang] ?? {};
            const started = [m.title, m.body].some((v) => typeof v === 'string' && v.trim() !== '');
            const required = audience.language !== 'all' || started;
            const title = text(e, `messages.${lang}.title`, m.title, { required, max: TITLE_MAX });
            const bodyText = text(e, `messages.${lang}.body`, m.body, { required, max: BODY_MAX });
            if (title && bodyText) messages[lang] = { title, body: bodyText };
        }
        if (audience.language === 'all' && !messages.en && !messages.ar && !e.has()) {
            e.add('messages.en.title', 'required');
            e.add('messages.en.body', 'required');
        }
        e.throwIfAny();
        return { audience, messages };
    }

    /** `actor` names the sender of a broadcast just created, before its sender is populated. */
    private view(row: any, actor?: Actor): BroadcastView {
        const populated = row.sentBy && typeof row.sentBy === 'object' && row.sentBy.username ? row.sentBy : null;
        const by: any = populated ?? (actor && (actor as any).username ? actor : null);
        return {
            _id: String(row._id),
            messages: row.messages,
            audience: row.audience,
            status: row.status,
            expected: row.expected,
            counts: row.counts,
            sentBy: by ? { _id: String(by._id), name: `${by.first_name ?? ''} ${by.last_name ?? ''}`.trim() || by.username } : null,
            finishedAt: row.finishedAt,
            error: row.error,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
        };
    }
}
