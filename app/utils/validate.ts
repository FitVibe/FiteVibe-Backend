import { Request } from 'express';
import { Types } from 'mongoose';
import { HttpError } from './httpError';

/**
 * Collects input problems per field, then throws them together as one 400
 * { code: "invalid_input", fields: { title: "required", ... } } so a form can mark every field at once.
 *
 * Reason codes: required, too_short, too_long, not_a_number, too_small, too_large, invalid,
 * invalid_url, invalid_date, not_found, duplicate.
 */
export class FieldErrors {
    readonly errors: Record<string, string> = {};

    add(field: string, reason: string): void {
        if (!this.errors[field]) this.errors[field] = reason;
    }

    has(field?: string): boolean {
        return field ? field in this.errors : Object.keys(this.errors).length > 0;
    }

    throwIfAny(message = 'Some fields need attention.'): void {
        if (this.has()) throw new HttpError(400, 'invalid_input', message, this.errors);
    }
}

type Opts = { required?: boolean };

const isBlank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

export function text(e: FieldErrors, field: string, value: unknown, o: Opts & { min?: number; max: number }): string | undefined {
    if (isBlank(value)) {
        if (o.required) e.add(field, 'required');
        return undefined;
    }
    if (typeof value !== 'string') {
        e.add(field, 'invalid');
        return undefined;
    }
    const v = value.trim();
    if (o.min && v.length < o.min) e.add(field, 'too_short');
    else if (v.length > o.max) e.add(field, 'too_long');
    return v;
}

export function number(
    e: FieldErrors,
    field: string,
    value: unknown,
    o: Opts & { min: number; max: number; integer?: boolean },
): number | undefined {
    if (isBlank(value)) {
        if (o.required) e.add(field, 'required');
        return undefined;
    }
    const n = typeof value === 'number' ? value : Number(String(value).trim());
    if (!Number.isFinite(n) || (o.integer && !Number.isInteger(n))) {
        e.add(field, 'not_a_number');
        return undefined;
    }
    if (n < o.min) e.add(field, 'too_small');
    else if (n > o.max) e.add(field, 'too_large');
    return n;
}

export function bool(e: FieldErrors, field: string, value: unknown): boolean | undefined {
    if (value === undefined) return undefined;
    if (typeof value === 'boolean') return value;
    e.add(field, 'invalid');
    return undefined;
}

export function oneOf<T extends string>(e: FieldErrors, field: string, value: unknown, allowed: readonly T[], o: Opts = {}): T | undefined {
    if (isBlank(value)) {
        if (o.required) e.add(field, 'required');
        return undefined;
    }
    if (!allowed.includes(value as T)) {
        e.add(field, 'invalid');
        return undefined;
    }
    return value as T;
}

/** http(s) URLs only: these are shown in the app as images and videos. */
export function url(e: FieldErrors, field: string, value: unknown, o: Opts = {}): string | undefined {
    const v = text(e, field, value, { ...o, max: 2048 });
    if (v === undefined) return undefined;
    try {
        const parsed = new URL(v);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('protocol');
        return v;
    } catch {
        e.add(field, 'invalid_url');
        return undefined;
    }
}

/** A calendar day, "YYYY-MM-DD" (or a full ISO date), stored as midnight UTC like the rest of the app. */
export function day(e: FieldErrors, field: string, value: unknown, o: Opts = {}): Date | undefined {
    if (isBlank(value)) {
        if (o.required) e.add(field, 'required');
        return undefined;
    }
    const d = new Date(String(value).trim());
    if (Number.isNaN(d.getTime())) {
        e.add(field, 'invalid_date');
        return undefined;
    }
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export function objectId(e: FieldErrors, field: string, value: unknown, o: Opts = {}): Types.ObjectId | undefined {
    if (isBlank(value)) {
        if (o.required) e.add(field, 'required');
        return undefined;
    }
    const v = String(value);
    if (!Types.ObjectId.isValid(v) || String(new Types.ObjectId(v)) !== v) {
        e.add(field, 'invalid');
        return undefined;
    }
    return new Types.ObjectId(v);
}

/** Route ids that are not valid ObjectIds answer 404, like ids that don't exist. */
export function idParam(req: Request, message = 'This item does not exist.', name = 'id'): string {
    const id = req.params[name];
    if (!id || !Types.ObjectId.isValid(id) || String(new Types.ObjectId(id)) !== id) {
        throw new HttpError(404, 'not_found', message);
    }
    return id;
}

/** True when the request body names this field, so PATCH can tell "leave as is" from "clear". */
export const sent = (body: Record<string, unknown>, field: string) => Object.prototype.hasOwnProperty.call(body, field);
