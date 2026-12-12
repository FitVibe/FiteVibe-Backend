import { Request, Response } from 'express';
import ContentChallengeService from '../services/ContentChallengeService';
import LibraryService from '../services/LibraryService';
import DailyPlanService from '../services/DailyPlanService';
import ArticleService from '../services/ArticleService';
import { sendError } from '../utils/httpError';
import { parseListQuery } from '../utils/listQuery';
import { idParam } from '../utils/validate';

const CHALLENGE_SORTS = {
    newest: { createdAt: -1 as const },
    oldest: { createdAt: 1 as const },
    updated: { updatedAt: -1 as const },
    title: { title: 1 as const },
    starts: { 'period.startDate': -1 as const },
};
const PARTICIPANT_SORTS = {
    points: { earnedPoints: -1 as const, joinedAt: 1 as const },
    joined: { joinedAt: -1 as const },
};
const WORKOUT_SORTS = { newest: { _id: -1 as const }, name: { name: 1 as const }, category: { category: 1 as const, name: 1 as const } };
const MEAL_SORTS = { newest: { _id: -1 as const }, name: { name: 1 as const }, calories: { calories: -1 as const } };
const PLAN_SORTS = { date: { date: -1 as const } };
const ARTICLE_SORTS = {
    updated: { updatedAt: -1 as const },
    newest: { createdAt: -1 as const },
    published: { publishedAt: -1 as const },
    title: { title: 1 as const },
};
const NO_ARTICLE = 'This article does not exist.';

type Handler = (req: Request, res: Response) => Promise<unknown>;

/** Wraps a handler so every error becomes the API's { status, code, message } shape. */
const route = (context: string, fn: Handler, created = false) => async (req: Request, res: Response) => {
    try {
        const data = await fn(req, res);
        res.status(created ? 201 : 200).json({ status: 'success', data: data ?? { deleted: true } });
    } catch (error) {
        sendError(res, error, `ContentController.${context}`);
    }
};

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

/**
 * /api/content/* — signed-in admins and coaches. Coaches see and change only their own challenges,
 * read the whole library and change only their own library items. Daily templates are admin only.
 */
export default class ContentController {
    constructor(
        private readonly challenges: ContentChallengeService,
        private readonly library: LibraryService,
        private readonly plans: DailyPlanService,
        private readonly articles: ArticleService,
    ) {}

    // Challenges
    listChallenges = route('listChallenges', (req) =>
        this.challenges.list(req.user as any, parseListQuery(req.query, { sorts: CHALLENGE_SORTS, defaultSort: 'updated' }), {
            status: str(req.query.status),
            access: str(req.query.access),
            owner: str(req.query.owner),
        }),
    );
    getChallenge = route('getChallenge', (req) => this.challenges.get(req.user as any, idParam(req, 'This challenge does not exist.')));
    createChallenge = route('createChallenge', (req) => this.challenges.create(req.user as any, req.body), true);
    updateChallenge = route('updateChallenge', (req) => this.challenges.update(req.user as any, idParam(req, 'This challenge does not exist.'), req.body));
    setChallengeStatus = route('setChallengeStatus', (req) =>
        this.challenges.setStatus(req.user as any, idParam(req, 'This challenge does not exist.'), req.body?.status),
    );
    deleteChallenge = route('deleteChallenge', (req) => this.challenges.remove(req.user as any, idParam(req, 'This challenge does not exist.')));
    participants = route('participants', (req) =>
        this.challenges.participants(
            req.user as any,
            idParam(req, 'This challenge does not exist.'),
            parseListQuery(req.query, { sorts: PARTICIPANT_SORTS, defaultSort: 'points' }),
            { status: str(req.query.status) },
        ),
    );

    // Workouts
    listWorkouts = route('listWorkouts', (req) =>
        this.library.listWorkouts(req.user as any, parseListQuery(req.query, { sorts: WORKOUT_SORTS, defaultSort: 'newest' }), {
            category: str(req.query.category),
            difficulty: str(req.query.difficulty),
            place: str(req.query.place),
            access: str(req.query.access),
            owner: str(req.query.owner),
        }),
    );
    workoutCategories = route('workoutCategories', () => this.library.workoutCategories());
    getWorkout = route('getWorkout', (req) => this.library.getWorkout(req.user as any, idParam(req, 'This workout does not exist.')));
    createWorkout = route('createWorkout', (req) => this.library.createWorkout(req.user as any, req.body), true);
    updateWorkout = route('updateWorkout', (req) => this.library.updateWorkout(req.user as any, idParam(req, 'This workout does not exist.'), req.body));
    deleteWorkout = route('deleteWorkout', (req) => this.library.deleteWorkout(req.user as any, idParam(req, 'This workout does not exist.')));

    // Meals
    listMeals = route('listMeals', (req) =>
        this.library.listMeals(req.user as any, parseListQuery(req.query, { sorts: MEAL_SORTS, defaultSort: 'newest' }), {
            access: str(req.query.access),
            owner: str(req.query.owner),
        }),
    );
    getMeal = route('getMeal', (req) => this.library.getMeal(req.user as any, idParam(req, 'This meal does not exist.')));
    createMeal = route('createMeal', (req) => this.library.createMeal(req.user as any, req.body), true);
    updateMeal = route('updateMeal', (req) => this.library.updateMeal(req.user as any, idParam(req, 'This meal does not exist.'), req.body));
    deleteMeal = route('deleteMeal', (req) => this.library.deleteMeal(req.user as any, idParam(req, 'This meal does not exist.')));

    // Daily templates (admin only, enforced in the router)
    listTrainingDays = route('listTrainingDays', (req) =>
        this.plans.listTraining(parseListQuery(req.query, { sorts: PLAN_SORTS, defaultSort: 'date' }), str(req.query.when)),
    );
    getTrainingDay = route('getTrainingDay', (req) => this.plans.getTraining(idParam(req, 'This training day does not exist.')));
    createTrainingDay = route('createTrainingDay', (req) => this.plans.createTraining(req.user as any, req.body), true);
    updateTrainingDay = route('updateTrainingDay', (req) => this.plans.updateTraining(req.user as any, idParam(req, 'This training day does not exist.'), req.body));
    deleteTrainingDay = route('deleteTrainingDay', (req) => this.plans.deleteTraining(req.user as any, idParam(req, 'This training day does not exist.')));

    listMealDays = route('listMealDays', (req) =>
        this.plans.listMeals(parseListQuery(req.query, { sorts: PLAN_SORTS, defaultSort: 'date' }), str(req.query.when)),
    );
    getMealDay = route('getMealDay', (req) => this.plans.getMeals(idParam(req, 'This meal day does not exist.')));
    createMealDay = route('createMealDay', (req) => this.plans.createMeals(req.user as any, req.body), true);
    updateMealDay = route('updateMealDay', (req) => this.plans.updateMeals(req.user as any, idParam(req, 'This meal day does not exist.'), req.body));
    deleteMealDay = route('deleteMealDay', (req) => this.plans.deleteMeals(req.user as any, idParam(req, 'This meal day does not exist.')));

    // Articles
    listArticles = route('listArticles', (req) =>
        this.articles.list(req.user as any, parseListQuery(req.query, { sorts: ARTICLE_SORTS, defaultSort: 'updated' }), {
            status: str(req.query.status),
            topic: str(req.query.topic),
            language: str(req.query.language),
            owner: str(req.query.owner),
        }),
    );
    getArticle = route('getArticle', (req) => this.articles.get(req.user as any, idParam(req, NO_ARTICLE)));
    createArticle = route('createArticle', (req) => this.articles.create(req.user as any, req.body), true);
    updateArticle = route('updateArticle', (req) => this.articles.update(req.user as any, idParam(req, NO_ARTICLE), req.body));
    setArticleStatus = route('setArticleStatus', (req) => this.articles.setStatus(req.user as any, idParam(req, NO_ARTICLE), req.body?.status));
    deleteArticle = route('deleteArticle', (req) => this.articles.remove(req.user as any, idParam(req, NO_ARTICLE)));
}
