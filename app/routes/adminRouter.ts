import { Router } from "express";
import { adminController } from "../controllers";
import { isAuthenticated, requireRole } from "../middlewares/authMiddleware";

const router = Router();

// Everything under /api/admin is for signed-in admins only.
router.use(isAuthenticated, requireRole("admin"));

router.get("/summary", adminController.summary);
router.get("/users", adminController.listUsers);
router.post("/users", adminController.createUser);
router.get("/users/:id", adminController.getUser);
router.patch("/users/:id", adminController.updateUser);
router.delete("/users/:id", adminController.deleteUser);
router.patch("/coaches/:id/approval", adminController.decideCoach);
router.get("/audit", adminController.auditLog);

export default router;
