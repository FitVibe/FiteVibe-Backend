import { Types } from 'mongoose';
import DailyTrainingPlanner from '@/infrastructure/database/models/dailyTrainingPlannerModel';
import DailyMeals from '@/infrastructure/database/models/dailyMealsModel';
import Workout from '@/infrastructure/database/models/workoutModel';
import Meal from '@/infrastructure/database/models/mealModel';
import AuditService from './AuditService';
import { ContentActor, diff } from './contentAccess';
import { HttpError } from '../utils/httpError';
import { ListQuery, ListResult, listResult } from '../utils/listQuery';
import { FieldErrors, bool, day, number, objectId, oneOf, sent, text } from '../utils/validate';

/**
 * The shared daily templates: one training day and one meal day per date, with no userId.
 * The home screen shows members today's template, or the most recent free one when today has none.
 * Members never change these: completing or logging works on their own copy.
 */
const TEMPLATE = { $or: [{ userId: { $exists: false } }, { userId: null }] };
const DAY_MS = 24 * 60 * 60 * 1000;
export const MEAL_TYPES = ['Breakfast', 'Lunch', 'Dinner', 'Snacks'] as const;

function todayUtc() {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

const isSameDay = (a?: Date, b?: Date) => !!a && !!b && new Date(a).getTime() === new Date(b).getTime();

/** Which template members get today, mirroring the home screen's lookup. */
async function servedToday(model: typeof DailyTrainingPlanner | typeof DailyMeals) {
    const start = todayUtc();
    const scheduled: any = await (model as any).findOne({ ...TEMPLATE, date: { $gte: start, $lt: new Date(start.getTime() + DAY_MS) } }, '_id date name').lean();
    if (scheduled) return { _id: String(scheduled._id), date: scheduled.date, name: scheduled.name, scheduledForToday: true };
    const fallback: any = await (model as any).findOne({ ...TEMPLATE, isFree: true, date: { $lte: new Date() } }, '_id date name').sort({ date: -1 }).lean();
    return fallback ? { _id: String(fallback._id), date: fallback.date, name: fallback.name, scheduledForToday: false } : null;
}

function whenQuery(when?: string): { query: Record<string, unknown>; sort: Record<string, 1 | -1> } {
    const today = todayUtc();
    if (when === 'past') return { query: { date: { $lt: today } }, sort: { date: -1 } };
    if (when === 'all') return { query: {}, sort: { date: -1 } };
    return { query: { date: { $gte: today } }, sort: { date: 1 } };
}

async function assertFreeDate(model: any, date: Date, exceptId?: Types.ObjectId) {
    const taken: any = await model.findOne({ ...TEMPLATE, date, ...(exceptId ? { _id: { $ne: exceptId } } : {}) }, '_id').lean();
    if (taken) {
        throw new HttpError(409, 'date_taken', 'There is already a plan for this day. Edit that one instead.', { date: 'taken' });
    }
}

export interface ServedToday {
    _id: string;
    date: Date;
    /** Training days only. */
    name?: string;
    scheduledForToday: boolean;
}

export interface TrainingPlanView {
    _id: string;
    name: string;
    date: Date;
    duration: number;
    isFree: boolean;
    isToday: boolean;
    exercises: Array<{
        workoutId: string;
        workout: { _id: string; name: string; category?: string; difficulty?: string; place?: string } | null;
        duration: number;
        repeatition: number;
        sets: number;
        kilos: number;
    }>;
    updatedAt?: Date;
}

export interface MealPlanView {
    _id: string;
    date: Date;
    isFree: boolean;
    isToday: boolean;
    meals: Array<{
        meal_type: (typeof MEAL_TYPES)[number];
        mealId: string;
        meal: { _id: string; name: string; calories: number; protein: number; carbs: number; fats: number; image?: string } | null;
    }>;
    totals: { calories: number; protein: number; carbs: number; fats: number };
    updatedAt?: Date;
}

function trainingView(p: any): TrainingPlanView {
    return {
        _id: String(p._id),
        name: p.name,
        date: p.date,
        duration: p.duration,
        isFree: p.isFree !== false,
        isToday: isSameDay(p.date, todayUtc()),
        exercises: (p.exercises ?? []).map((x: any) => {
            const w = x.workoutId && typeof x.workoutId === 'object' && x.workoutId.name ? x.workoutId : null;
            return {
                workoutId: String(w?._id ?? x.workoutId),
                workout: w ? { _id: String(w._id), name: w.name, category: w.category, difficulty: w.difficulty, place: w.place } : null,
                duration: x.duration ?? 0,
                repeatition: x.repeatition ?? 0,
                sets: x.sets ?? 1,
                kilos: x.kilos ?? 0,
            };
        }),
        updatedAt: p.updatedAt,
    };
}

function mealPlanView(p: any): MealPlanView {
    const totals = { calories: 0, protein: 0, carbs: 0, fats: 0 };
    const meals = (p.meals ?? [])
        .map((x: any) => {
            const m = x.mealId && typeof x.mealId === 'object' && x.mealId.name ? x.mealId : null;
            if (m) {
                totals.calories += m.calories ?? 0;
                totals.protein += m.protein ?? 0;
                totals.carbs += m.carbs ?? 0;
                totals.fats += m.fats ?? 0;
            }
            return {
                meal_type: x.meal_type,
                mealId: String(m?._id ?? x.mealId),
                meal: m
                    ? { _id: String(m._id), name: m.name, calories: m.calories ?? 0, protein: m.protein ?? 0, carbs: m.carbs ?? 0, fats: m.fats ?? 0, image: m.image || undefined }
                    : null,
            };
        })
        .sort((a: any, b: any) => MEAL_TYPES.indexOf(a.meal_type) - MEAL_TYPES.indexOf(b.meal_type));
    return { _id: String(p._id), date: p.date, isFree: p.isFree !== false, isToday: isSameDay(p.date, todayUtc()), meals, totals, updatedAt: p.updatedAt };
}

export default class DailyPlanService {
    constructor(private readonly audit: AuditService) {}

    // ── Training days ──────────────────────────────────────────────────

    async listTraining(q: ListQuery, when?: string): Promise<ListResult<TrainingPlanView> & { servedToday: ServedToday | null }> {
        const w = whenQuery(when);
        const query = { ...TEMPLATE, ...w.query };
        const [rows, total, today] = await Promise.all([
            DailyTrainingPlanner.find(query).sort(w.sort).skip(q.skip).limit(q.limit).populate('exercises.workoutId', 'name category difficulty place').lean(),
            DailyTrainingPlanner.countDocuments(query),
            servedToday(DailyTrainingPlanner),
        ]);
        return { ...listResult(rows.map(trainingView), total, q), servedToday: today };
    }

    async getTraining(id: string): Promise<TrainingPlanView> {
        const p = await DailyTrainingPlanner.findOne({ _id: id, ...TEMPLATE }).populate('exercises.workoutId', 'name category difficulty place').lean();
        if (!p) throw new HttpError(404, 'not_found', 'This training day does not exist.');
        return trainingView(p);
    }

    private async parseTraining(body: any, partial: boolean) {
        const e = new FieldErrors();
        const has = (f: string) => !partial || sent(body, f);
        const out: Record<string, any> = {};
        if (has('name')) out.name = text(e, 'name', body.name, { required: true, min: 2, max: 120 });
        if (has('date')) out.date = day(e, 'date', body.date, { required: true });
        if (has('duration')) out.duration = number(e, 'duration', body.duration, { required: true, min: 1, max: 600, integer: true });
        if (has('isFree')) out.isFree = bool(e, 'isFree', body.isFree) ?? true;
        if (has('exercises')) {
            const list = Array.isArray(body.exercises) ? body.exercises : null;
            if (!list || list.length === 0) e.add('exercises', 'required');
            else if (list.length > 50) e.add('exercises', 'too_large');
            else {
                out.exercises = list.map((x: any, i: number) => ({
                    workoutId: objectId(e, `exercises.${i}.workoutId`, x?.workoutId, { required: true }),
                    duration: number(e, `exercises.${i}.duration`, x?.duration, { min: 0, max: 3600, integer: true }) ?? 0,
                    repeatition: number(e, `exercises.${i}.repeatition`, x?.repeatition, { min: 0, max: 1000, integer: true }) ?? 0,
                    sets: number(e, `exercises.${i}.sets`, x?.sets, { min: 1, max: 50, integer: true }) ?? 1,
                    kilos: number(e, `exercises.${i}.kilos`, x?.kilos, { min: 0, max: 1000 }) ?? 0,
                }));
                const ids = [...new Set(out.exercises.map((x: any) => x.workoutId && String(x.workoutId)).filter(Boolean))];
                const found = new Set((await Workout.find({ _id: { $in: ids } }, '_id').lean()).map((w: any) => String(w._id)));
                out.exercises.forEach((x: any, i: number) => {
                    if (x.workoutId && !found.has(String(x.workoutId))) e.add(`exercises.${i}.workoutId`, 'not_found');
                });
            }
        }
        e.throwIfAny();
        return out;
    }

    async createTraining(actor: ContentActor, body: any) {
        const input = await this.parseTraining(body ?? {}, false);
        await assertFreeDate(DailyTrainingPlanner, input.date);
        const created = await DailyTrainingPlanner.create({ ...input, isCompleted: false });
        await this.audit.record({ actorId: actor._id, action: 'training_plan.created', targetType: 'training_plan', targetId: created._id as Types.ObjectId, targetLabel: created.name });
        return this.getTraining(String(created._id));
    }

    async updateTraining(actor: ContentActor, id: string, body: any) {
        const current: any = await DailyTrainingPlanner.findOne({ _id: id, ...TEMPLATE }).lean();
        if (!current) throw new HttpError(404, 'not_found', 'This training day does not exist.');
        const input = await this.parseTraining(body ?? {}, true);
        if (input.date) await assertFreeDate(DailyTrainingPlanner, input.date, current._id);
        const changes = diff(current, input, Object.keys(input), ['name', 'date', 'duration', 'isFree']);
        if (Object.keys(changes).length) {
            await DailyTrainingPlanner.updateOne({ _id: id }, { $set: input });
            await this.audit.record({ actorId: actor._id, action: 'training_plan.updated', targetType: 'training_plan', targetId: current._id, targetLabel: input.name ?? current.name, changes });
        }
        return this.getTraining(id);
    }

    async deleteTraining(actor: ContentActor, id: string) {
        const current: any = await DailyTrainingPlanner.findOne({ _id: id, ...TEMPLATE }).lean();
        if (!current) throw new HttpError(404, 'not_found', 'This training day does not exist.');
        await DailyTrainingPlanner.deleteOne({ _id: current._id });
        await this.audit.record({ actorId: actor._id, action: 'training_plan.deleted', targetType: 'training_plan', targetId: current._id, targetLabel: current.name });
    }

    // ── Meal days ──────────────────────────────────────────────────────

    async listMeals(q: ListQuery, when?: string): Promise<ListResult<MealPlanView> & { servedToday: ServedToday | null }> {
        const w = whenQuery(when);
        const query = { ...TEMPLATE, ...w.query };
        const [rows, total, today] = await Promise.all([
            DailyMeals.find(query).sort(w.sort).skip(q.skip).limit(q.limit).populate('meals.mealId', 'name calories protein carbs fats image').lean(),
            DailyMeals.countDocuments(query),
            servedToday(DailyMeals),
        ]);
        return { ...listResult(rows.map(mealPlanView), total, q), servedToday: today };
    }

    async getMeals(id: string): Promise<MealPlanView> {
        const p = await DailyMeals.findOne({ _id: id, ...TEMPLATE }).populate('meals.mealId', 'name calories protein carbs fats image').lean();
        if (!p) throw new HttpError(404, 'not_found', 'This meal day does not exist.');
        return mealPlanView(p);
    }

    private async parseMeals(body: any, partial: boolean) {
        const e = new FieldErrors();
        const has = (f: string) => !partial || sent(body, f);
        const out: Record<string, any> = {};
        if (has('date')) out.date = day(e, 'date', body.date, { required: true });
        if (has('isFree')) out.isFree = bool(e, 'isFree', body.isFree) ?? true;
        if (has('meals')) {
            const list = Array.isArray(body.meals) ? body.meals : null;
            if (!list || list.length === 0) e.add('meals', 'required');
            else {
                const seen = new Set<string>();
                // One meal per slot: logging in the app finds a meal by its slot name.
                out.meals = list.map((x: any, i: number) => {
                    const mealType = oneOf(e, `meals.${i}.meal_type`, x?.meal_type, MEAL_TYPES, { required: true });
                    if (mealType && seen.has(mealType)) e.add(`meals.${i}.meal_type`, 'duplicate');
                    if (mealType) seen.add(mealType);
                    return { meal_type: mealType, mealId: objectId(e, `meals.${i}.mealId`, x?.mealId, { required: true }), status: 'pending' };
                });
                const ids = [...new Set(out.meals.map((x: any) => x.mealId && String(x.mealId)).filter(Boolean))];
                const found = new Set((await Meal.find({ _id: { $in: ids } }, '_id').lean()).map((m: any) => String(m._id)));
                out.meals.forEach((x: any, i: number) => {
                    if (x.mealId && !found.has(String(x.mealId))) e.add(`meals.${i}.mealId`, 'not_found');
                });
            }
        }
        e.throwIfAny();
        return out;
    }

    async createMeals(actor: ContentActor, body: any) {
        const input = await this.parseMeals(body ?? {}, false);
        await assertFreeDate(DailyMeals, input.date);
        const created = await DailyMeals.create({ ...input, is_complete: false });
        await this.audit.record({ actorId: actor._id, action: 'meal_plan.created', targetType: 'meal_plan', targetId: created._id as Types.ObjectId, targetLabel: created.date.toISOString().slice(0, 10) });
        return this.getMeals(String(created._id));
    }

    async updateMeals(actor: ContentActor, id: string, body: any) {
        const current: any = await DailyMeals.findOne({ _id: id, ...TEMPLATE }).lean();
        if (!current) throw new HttpError(404, 'not_found', 'This meal day does not exist.');
        const input = await this.parseMeals(body ?? {}, true);
        if (input.date) await assertFreeDate(DailyMeals, input.date, current._id);
        const changes = diff(current, input, Object.keys(input), ['date', 'isFree']);
        if (Object.keys(changes).length) {
            await DailyMeals.updateOne({ _id: id }, { $set: { ...input, ...(input.meals ? { is_complete: false } : {}) } });
            const label = (input.date ?? current.date).toISOString().slice(0, 10);
            await this.audit.record({ actorId: actor._id, action: 'meal_plan.updated', targetType: 'meal_plan', targetId: current._id, targetLabel: label, changes });
        }
        return this.getMeals(id);
    }

    async deleteMeals(actor: ContentActor, id: string) {
        const current: any = await DailyMeals.findOne({ _id: id, ...TEMPLATE }).lean();
        if (!current) throw new HttpError(404, 'not_found', 'This meal day does not exist.');
        await DailyMeals.deleteOne({ _id: current._id });
        await this.audit.record({ actorId: actor._id, action: 'meal_plan.deleted', targetType: 'meal_plan', targetId: current._id, targetLabel: current.date.toISOString().slice(0, 10) });
    }
}
