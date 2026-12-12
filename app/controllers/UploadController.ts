import crypto from 'crypto';
import { Request, Response } from 'express';
import { UploadedFile } from 'express-fileupload';
import { uploadFile } from '@/infrastructure/minio/minioClient';
import AuditService from '../services/AuditService';
import { HttpError, sendError } from '../utils/httpError';

const MB = 1024 * 1024;

/**
 * Accepted files. The type is checked from the file's first bytes, not only from
 * the name or Content-Type the browser sends, so a renamed file is refused.
 */
const KINDS: Record<string, { ext: string; maxBytes: number; matches: (b: Buffer) => boolean }> = {
    'image/jpeg': { ext: 'jpg', maxBytes: 5 * MB, matches: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
    'image/png': { ext: 'png', maxBytes: 5 * MB, matches: (b) => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) },
    'image/webp': { ext: 'webp', maxBytes: 5 * MB, matches: (b) => b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' },
    'video/mp4': { ext: 'mp4', maxBytes: 100 * MB, matches: (b) => b.toString('ascii', 4, 8) === 'ftyp' },
    'video/webm': { ext: 'webm', maxBytes: 100 * MB, matches: (b) => b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) },
};

const FOLDERS = ['challenges', 'workouts', 'meals', 'articles', 'testimonials', 'coaches', 'partners', 'avatars', 'misc'] as const;

export default class UploadController {
    constructor(private readonly audit: AuditService) {}

    /** POST /api/uploads  (multipart: file, folder?) -> { url, key, contentType, size } */
    upload = async (req: Request, res: Response): Promise<void> => {
        try {
            const raw = req.files?.file;
            if (!raw) throw new HttpError(400, 'file_required', 'Send the file in a "file" field.');
            if (Array.isArray(raw)) throw new HttpError(400, 'one_file_only', 'Send one file at a time.');
            const file = raw as UploadedFile;

            const kind = KINDS[file.mimetype];
            if (!kind || !kind.matches(file.data)) {
                throw new HttpError(415, 'unsupported_type', 'Use a JPEG, PNG or WebP image, or an MP4 or WebM video.');
            }
            if (file.size > kind.maxBytes) {
                throw new HttpError(413, 'file_too_large', `This file is larger than ${kind.maxBytes / MB} MB.`);
            }

            const folder = FOLDERS.includes(req.body?.folder) ? req.body.folder : 'misc';
            const now = new Date();
            const key = `uploads/${folder}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${crypto.randomUUID()}.${kind.ext}`;
            const url = await uploadFile(key, file.data, file.mimetype);

            const user = req.user as any;
            await this.audit.record({ actorId: user._id, action: 'file.uploaded', targetType: 'file', targetLabel: key });

            res.status(201).json({ status: 'success', data: { url, key, contentType: file.mimetype, size: file.size } });
        } catch (error) {
            sendError(res, error, 'UploadController');
        }
    };
}
