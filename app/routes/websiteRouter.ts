import { Router } from "express";
import { websiteController } from "../controllers";
import { rateLimit } from "../middlewares/rateLimit";

/** The public website: its contact and newsletter forms, the counts on the landing page, the blog, testimonials, coaches and partners. No sign-in. */
const router = Router();

router.post("/contact", rateLimit({ name: "contact", max: 5, windowMs: 10 * 60_000 }), websiteController.contact);
router.post("/newsletter", rateLimit({ name: "newsletter", max: 10, windowMs: 10 * 60_000 }), websiteController.subscribe);
router.get("/site/stats", websiteController.landingStats);
router.get("/site/articles", websiteController.articleList);
router.get("/site/articles/:slug", websiteController.article);
router.get("/site/testimonials", websiteController.testimonialList);
router.get("/site/coaches", websiteController.coachList);
router.get("/site/coaches/:slug", websiteController.coach);
router.get("/site/partners", websiteController.partnerList);

export default router;
