import { Router } from "express";
import { websiteController } from "../controllers";
import { rateLimit } from "../middlewares/rateLimit";

/** The public website: its contact and newsletter forms, and the counts on the landing page. No sign-in. */
const router = Router();

router.post("/contact", rateLimit({ name: "contact", max: 5, windowMs: 10 * 60_000 }), websiteController.contact);
router.post("/newsletter", rateLimit({ name: "newsletter", max: 10, windowMs: 10 * 60_000 }), websiteController.subscribe);
router.get("/site/stats", websiteController.landingStats);

export default router;
