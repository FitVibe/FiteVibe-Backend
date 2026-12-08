import { Types } from 'mongoose';
import Workout from '@/infrastructure/database/models/workoutModel';
import Meal from '@/infrastructure/database/models/mealModel';
import Challenge from '@/infrastructure/database/models/challengeModel';
import DailyTrainingPlanner from '@/infrastructure/database/models/dailyTrainingPlannerModel';
import DailyMeals from '@/infrastructure/database/models/dailyMealsModel';
import AuditService from './AuditService';
import { ContentActor, PERSON_FIELDS, PersonView, assertCanEdit, canEdit, diff, personView } from './contentAccess';
import { HttpError } from '../utils/httpError';
import { ListQuery, ListResult, escapeRegex, listResult, searchFilter } from '../utils/listQuery';
import { FieldErrors, bool, number, oneOf, sent, text, url } from '../utils/validate';

export const DIFFICULTIES = ['Beginner', 'Intermediate', 'Advanced'] as const;
export const PLACES = ['Home', 'Gym', 'Outdoor'] as const;

/** Shared templates have no userId; a member's own copies do. */
const TEMPLATE = { $or: [{ userId: { $exists: false } }, { userId: null }] };

export interface Usage {
    /** Daily templates (training days or meal days) that include it. */
    templates: number;
    /** Challenges with a day-by-day task linked to it. */
    challenges: number;
}

export interface WorkoutView {
    _id: string;
    name: string;
    category: string;
    difficulty: string;
    place: string;
    video: string;
    description: string;
    isFree: boolean;
    createdBy: PersonView | null;
    createdAt?: Date;
    updatedAt?: Date;
}

export interface MealView {
    _id: string;
    name: string;
    carbs: number;
    protein: number;
    fats: number;
    calories: number;
    ingredients: string[];
    image?: string;
    isFree: boolean;
    createdBy: PersonView | null;
    createdAt?: Date;
    updatedAt?: Date;
}

const workoutView = (w: any): WorkoutView => ({
    _id: String(w._id),
    name: w.name,
    category: w.category,
    difficulty: w.difficulty,
    place: w.place,
    video: w.video,
    description: w.description,
    isFree: w.isFree !== false,
    createdBy: personView(w.createdBy),
    createdAt: w.createdAt ?? (w._id as Types.ObjectId).getTimestamp(),
    updatedAt: w.updatedAt,
});

const mealView = (m: any): MealView => ({
    _id: String(m._id),
    name: m.name,
    carbs: m.carbs ?? 0,
    protein: m.protein ?? 0,
    fats: m.fats ?? 0,
    calories: m.calories ?? 0,
    ingredients: m.ingredients ?? [],
    image: m.image || undefined,
    isFree: m.isFree !== false,
    createdBy: personView(m.createdBy),
    createdAt: m.createdAt ?? (m._id as Types.ObjectId).getTimestamp(),
    updatedAt: m.updatedAt,
});

const access = (value?: string) => (value === 'free' ? { isFree: true } : value === 'premium' ? { isFree: false } : {});
const ownedBy = (actor: ContentActor, owner?: string) => (owner === 'mine' ? { createdBy: new Types.ObjectId(String(actor._id)) } : {});

function inUse(kind: 'workout' | 'meal', usage: Usage) {
    const where = [
        usage.templates ? `${usage.templates} daily ${kind === 'workout' ? 'training' : 'meal'} plan(s)` : '',
        usage.challenges ? `${usage.challenges} challenge(s)` : '',
    ].filter(Boolean);
    return new HttpError(409, 'in_use', `This ${kind} is used in ${where.join(' and ')}. Remove it from them first.`);
}

/** The workout and meal libraries. Everyone in the workspace reads them; a coach changes only their own items. */
export default class LibraryService {
    constructor(private readonly audit: AuditService) {}

    // ── Workouts ────────────────────────────────────────────────────────

    async listWorkouts(
        actor: ContentActor,
        q: ListQuery,
        f: { category?: string; difficulty?: string; place?: string; access?: string; owner?: string },
    ): Promise<ListResult<WorkoutView>> {
        const query: Record<string, unknown> = {
            ...searchFilter(q.search, ['name', 'category', 'description']),
            ...(f.category ? { category: { $regex: `^${escapeRegex(f.category)}$`, $options: 'i' } } : {}),
            ...(DIFFICULTIES.includes(f.difficulty as any) ? { difficulty: f.difficulty } : {}),
            ...(PLACES.includes(f.place as any) ? { place: f.place } : {}),
            ...access(f.access),
            ...ownedBy(actor, f.owner),
        };
        const [rows, total] = await Promise.all([
            Workout.find(query).sort({ ...q.sort, _id: -1 }).skip(q.skip).limit(q.limit).populate('createdBy', PERSON_FIELDS).lean(),
            Workout.countDocuments(query),
        ]);
        return listResult(rows.map(workoutView), total, q);
    }

    /** Categories already in use, so new workouts reuse the same spelling. */
    async workoutCategories(): Promise<string[]> {
        const values = (await Workout.distinct('category')) as string[];
        return values.filter(Boolean).sort((a, b) => a.localeCompare(b));
    }

    private async workoutUsage(id: Types.ObjectId): Promise<Usage> {
        const [templates, challenges] = await Promise.all([
            DailyTrainingPlanner.countDocuments({ 'exercises.workoutId': id, ...TEMPLATE }),
            Challenge.countDocuments({ 'dailyTasks.workoutId': id }),
        ]);
        return { templates, challenges };
    }

    async getWorkout(actor: ContentActor, id: string) {
        const w: any = await Workout.findById(id).populate('createdBy', PERSON_FIELDS).lean();
        if (!w) throw new HttpError(404, 'not_found', 'This workout does not exist.');
        return { ...workoutView(w), usage: await this.workoutUsage(w._id), canEdit: canEdit(actor, w.createdBy) };
    }

    private parseWorkout(body: any, partial: boolean) {
        const e = new FieldErrors();
        const has = (f: string) => !partial || sent(body, f);
        const out: Record<string, any> = {};
        if (has('name')) out.name = text(e, 'name', body.name, { required: true, min: 2, max: 120 });
        if (has('category')) out.category = text(e, 'category', body.category, { required: true, min: 2, max: 60 });
        if (has('difficulty')) out.difficulty = oneOf(e, 'difficulty', body.difficulty, DIFFICULTIES, { required: true });
        if (has('place')) out.place = oneOf(e, 'place', body.place, PLACES, { required: true });
        if (has('video')) out.video = url(e, 'video', body.video, { required: true });
        if (has('description')) out.description = text(e, 'description', body.description, { required: true, max: 3000 });
        if (has('isFree')) out.isFree = bool(e, 'isFree', body.isFree) ?? true;
        e.throwIfAny();
        return out;
    }

    async createWorkout(actor: ContentActor, body: any) {
        const input = this.parseWorkout(body ?? {}, false);
        const created = await Workout.create({ ...input, createdBy: new Types.ObjectId(String(actor._id)) });
        await this.audit.record({ actorId: actor._id, action: 'workout.created', targetType: 'workout', targetId: created._id as Types.ObjectId, targetLabel: created.name });
        return this.getWorkout(actor, String(created._id));
    }

    async updateWorkout(actor: ContentActor, id: string, body: any) {
        const current: any = await Workout.findById(id).lean();
        if (!current) throw new HttpError(404, 'not_found', 'This workout does not exist.');
        assertCanEdit(actor, current.createdBy);
        const input = this.parseWorkout(body ?? {}, true);
        const changes = diff(current, input, Object.keys(input), ['name', 'category', 'difficulty', 'place', 'isFree']);
        if (Object.keys(changes).length) {
            await Workout.updateOne({ _id: id }, { $set: input });
            await this.audit.record({ actorId: actor._id, action: 'workout.updated', targetType: 'workout', targetId: current._id, targetLabel: input.name ?? current.name, changes });
        }
        return this.getWorkout(actor, id);
    }

    async deleteWorkout(actor: ContentActor, id: string) {
        const current: any = await Workout.findById(id).lean();
        if (!current) throw new HttpError(404, 'not_found', 'This workout does not exist.');
        assertCanEdit(actor, current.createdBy);
        const usage = await this.workoutUsage(current._id);
        if (usage.templates || usage.challenges) throw inUse('workout', usage);
        await Workout.deleteOne({ _id: current._id });
        await this.audit.record({ actorId: actor._id, action: 'workout.deleted', targetType: 'workout', targetId: current._id, targetLabel: current.name });
    }

    // ── Meals ───────────────────────────────────────────────────────────

    async listMeals(actor: ContentActor, q: ListQuery, f: { access?: string; owner?: string }): Promise<ListResult<MealView>> {
        const query: Record<string, unknown> = {
            ...searchFilter(q.search, ['name', 'ingredients']),
            ...access(f.access),
            ...ownedBy(actor, f.owner),
        };
        const [rows, total] = await Promise.all([
            Meal.find(query).sort({ ...q.sort, _id: -1 }).skip(q.skip).limit(q.limit).populate('createdBy', PERSON_FIELDS).lean(),
            Meal.countDocuments(query),
        ]);
        return listResult(rows.map(mealView), total, q);
    }

    private async mealUsage(id: Types.ObjectId): Promise<Usage> {
        const [templates, challenges] = await Promise.all([
            DailyMeals.countDocuments({ 'meals.mealId': id, ...TEMPLATE }),
            Challenge.countDocuments({ 'dailyTasks.mealId': id }),
        ]);
        return { templates, challenges };
    }

    async getMeal(actor: ContentActor, id: string) {
        const m: any = await Meal.findById(id).populate('createdBy', PERSON_FIELDS).lean();
        if (!m) throw new HttpError(404, 'not_found', 'This meal does not exist.');
        return { ...mealView(m), usage: await this.mealUsage(m._id), canEdit: canEdit(actor, m.createdBy) };
    }

    private parseMeal(body: any, partial: boolean) {
        const e = new FieldErrors();
        const has = (f: string) => !partial || sent(body, f);
        const out: Record<string, any> = {};
        const grams = { min: 0, max: 1000 };
        if (has('name')) out.name = text(e, 'name', body.name, { required: true, min: 2, max: 120 });
        if (has('carbs')) out.carbs = number(e, 'carbs', body.carbs, { required: true, ...grams });
        if (has('protein')) out.protein = number(e, 'protein', body.protein, { required: true, ...grams });
        if (has('fats')) out.fats = number(e, 'fats', body.fats, { required: true, ...grams });
        if (has('calories')) out.calories = number(e, 'calories', body.calories, { required: true, min: 0, max: 5000, integer: true });
        if (has('image')) out.image = url(e, 'image', body.image) ?? '';
        if (has('isFree')) out.isFree = bool(e, 'isFree', body.isFree) ?? true;
        if (has('ingredients')) {
            const list = Array.isArray(body.ingredients) ? body.ingredients : null;
            if (!list) e.add('ingredients', 'invalid');
            else {
                const clean = list.map((x: unknown, i: number) => text(e, `ingredients.${i}`, x, { required: true, max: 160 })).filter(Boolean);
                if (clean.length === 0) e.add('ingredients', 'required');
                else if (clean.length > 40) e.add('ingredients', 'too_large');
                out.ingredients = clean;
            }
        }
        e.throwIfAny();
        return out;
    }

    async createMeal(actor: ContentActor, body: any) {
        const input = this.parseMeal(body ?? {}, false);
        if (!input.image) delete input.image;
        const created = await Meal.create({ ...input, createdBy: new Types.ObjectId(String(actor._id)) });
        await this.audit.record({ actorId: actor._id, action: 'meal.created', targetType: 'meal', targetId: created._id as Types.ObjectId, targetLabel: created.name });
        return this.getMeal(actor, String(created._id));
    }

    async updateMeal(actor: ContentActor, id: string, body: any) {
        const current: any = await Meal.findById(id).lean();
        if (!current) throw new HttpError(404, 'not_found', 'This meal does not exist.');
        assertCanEdit(actor, current.createdBy);
        const input = this.parseMeal(body ?? {}, true);
        const changes = diff(current, input, Object.keys(input), ['name', 'carbs', 'protein', 'fats', 'calories', 'isFree']);
        if (Object.keys(changes).length) {
            const { image, ...rest } = input;
            await Meal.updateOne(
                { _id: id },
                { $set: { ...rest, ...(image ? { image } : {}) }, ...(sent(input, 'image') && !image ? { $unset: { image: 1 } } : {}) },
            );
            await this.audit.record({ actorId: actor._id, action: 'meal.updated', targetType: 'meal', targetId: current._id, targetLabel: input.name ?? current.name, changes });
        }
        return this.getMeal(actor, id);
    }

    async deleteMeal(actor: ContentActor, id: string) {
        const current: any = await Meal.findById(id).lean();
        if (!current) throw new HttpError(404, 'not_found', 'This meal does not exist.');
        assertCanEdit(actor, current.createdBy);
        const usage = await this.mealUsage(current._id);
        if (usage.templates || usage.challenges) throw inUse('meal', usage);
        await Meal.deleteOne({ _id: current._id });
        await this.audit.record({ actorId: actor._id, action: 'meal.deleted', targetType: 'meal', targetId: current._id, targetLabel: current.name });
    }
}
