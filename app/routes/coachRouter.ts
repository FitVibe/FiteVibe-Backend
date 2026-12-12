import { Router } from "express";
import { coachController as c } from "../controllers";
import { isAuthenticated, requireRole } from "../middlewares/authMiddleware";

/** The coach's own workspace: their website profile and the members assigned to them. */
const router = Router();

router.use(isAuthenticated, requireRole("coach"));

router.get("/summary", c.summary);
router.get("/profile", c.profile);
router.put("/profile", c.saveProfile);
router.patch("/profile/status", c.setProfileStatus);
router.get("/members", c.memberList);
router.get("/members/:id", c.member);

export default router;
