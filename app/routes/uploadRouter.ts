import { Router } from "express";
import { uploadController } from "../controllers";
import { isAuthenticated, requireRole } from "../middlewares/authMiddleware";

const router = Router();

// Images and videos for content (challenges, workouts, meals). Members upload through their own features.
router.post("/", isAuthenticated, requireRole("admin", "coach"), uploadController.upload);

export default router;
