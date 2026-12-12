import { Router } from "express";
import { contentController as c } from "../controllers";
import { isAuthenticated, requireRole } from "../middlewares/authMiddleware";

const router = Router();

// Content management for the web workspace: admins and coaches only.
router.use(isAuthenticated, requireRole("admin", "coach"));

router.get("/challenges", c.listChallenges);
router.post("/challenges", c.createChallenge);
router.get("/challenges/:id", c.getChallenge);
router.patch("/challenges/:id", c.updateChallenge);
router.patch("/challenges/:id/status", c.setChallengeStatus);
router.delete("/challenges/:id", c.deleteChallenge);
router.get("/challenges/:id/participants", c.participants);

router.get("/workouts", c.listWorkouts);
router.get("/workouts/categories", c.workoutCategories);
router.post("/workouts", c.createWorkout);
router.get("/workouts/:id", c.getWorkout);
router.patch("/workouts/:id", c.updateWorkout);
router.delete("/workouts/:id", c.deleteWorkout);

router.get("/meals", c.listMeals);
router.post("/meals", c.createMeal);
router.get("/meals/:id", c.getMeal);
router.patch("/meals/:id", c.updateMeal);
router.delete("/meals/:id", c.deleteMeal);

// Articles for the website's blog: a coach writes and publishes their own, admins everyone's.
router.get("/articles", c.listArticles);
router.post("/articles", c.createArticle);
router.get("/articles/:id", c.getArticle);
router.patch("/articles/:id", c.updateArticle);
router.patch("/articles/:id/status", c.setArticleStatus);
router.delete("/articles/:id", c.deleteArticle);

// The shared daily templates every member sees: admins only.
const adminOnly = requireRole("admin");
router.get("/plans/training", adminOnly, c.listTrainingDays);
router.post("/plans/training", adminOnly, c.createTrainingDay);
router.get("/plans/training/:id", adminOnly, c.getTrainingDay);
router.patch("/plans/training/:id", adminOnly, c.updateTrainingDay);
router.delete("/plans/training/:id", adminOnly, c.deleteTrainingDay);

router.get("/plans/meals", adminOnly, c.listMealDays);
router.post("/plans/meals", adminOnly, c.createMealDay);
router.get("/plans/meals/:id", adminOnly, c.getMealDay);
router.patch("/plans/meals/:id", adminOnly, c.updateMealDay);
router.delete("/plans/meals/:id", adminOnly, c.deleteMealDay);

export default router;
