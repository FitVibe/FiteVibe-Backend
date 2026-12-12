import { Router } from "express";
import { adminCommunityController, adminController, adminNotificationController, adminSubscriptionController, websiteController } from "../controllers";
import { isAuthenticated, requireRole } from "../middlewares/authMiddleware";

const router = Router();

// Everything under /api/admin is for signed-in admins only.
router.use(isAuthenticated, requireRole("admin"));

router.get("/summary", adminController.summary);
router.get("/stats", websiteController.overview);
router.get("/users", adminController.listUsers);
router.post("/users", adminController.createUser);
router.get("/users/:id", adminController.getUser);
router.patch("/users/:id", adminController.updateUser);
router.delete("/users/:id", adminController.deleteUser);
router.patch("/coaches/:id/approval", adminController.decideCoach);
router.get("/audit", adminController.auditLog);

// Subscriptions and payments
router.get("/subscriptions", adminSubscriptionController.list);
router.get("/subscriptions/stats", adminSubscriptionController.stats);
router.get("/payment-events", adminSubscriptionController.paymentEvents);
router.post("/users/:id/subscription/cancel", adminSubscriptionController.cancel);
router.post("/users/:id/subscription/resume", adminSubscriptionController.resume);
router.put("/users/:id/subscription/free-access", adminSubscriptionController.freeAccess);

// Community moderation
router.get("/community/posts", adminCommunityController.posts);
router.get("/community/comments", adminCommunityController.comments);
router.get("/community/reports", adminCommunityController.reports);
router.get("/community/challenges", adminCommunityController.challenges);
router.get("/community/posts/:id", adminCommunityController.getPost);
router.post("/community/posts/:id/hide", adminCommunityController.hidePost);
router.post("/community/posts/:id/restore", adminCommunityController.restorePost);
router.post("/community/posts/:id/dismiss-reports", adminCommunityController.dismissPostReports);
router.delete("/community/posts/:id", adminCommunityController.deletePost);
router.post("/community/comments/:id/hide", adminCommunityController.hideComment);
router.post("/community/comments/:id/restore", adminCommunityController.restoreComment);
router.post("/community/comments/:id/dismiss-reports", adminCommunityController.dismissCommentReports);
router.delete("/community/comments/:id", adminCommunityController.deleteComment);

// Messages to members, and reminder health
router.post("/notifications/audience", adminNotificationController.audience);
router.post("/notifications/broadcasts", adminNotificationController.broadcast);
router.get("/notifications/broadcasts", adminNotificationController.history);
router.get("/notifications/broadcasts/:id", adminNotificationController.getBroadcast);
router.get("/notifications/reminders", adminNotificationController.reminderHealth);

// The public website's contact messages, newsletter subscribers, testimonials, coaches and partners
router.get("/website/messages", websiteController.messages);
router.get("/website/messages/export", websiteController.exportMessages);
router.patch("/website/messages/:id", websiteController.setMessageStatus);
router.delete("/website/messages/:id", websiteController.deleteMessage);
router.get("/website/subscribers", websiteController.subscribers);
router.get("/website/subscribers/export", websiteController.exportSubscribers);
router.post("/website/subscribers/:id/unsubscribe", websiteController.unsubscribe);
router.delete("/website/subscribers/:id", websiteController.deleteSubscriber);
router.get("/website/testimonials", websiteController.adminTestimonials);
router.post("/website/testimonials", websiteController.createTestimonial);
router.put("/website/testimonials/order", websiteController.reorderTestimonials);
router.patch("/website/testimonials/:id", websiteController.updateTestimonial);
router.delete("/website/testimonials/:id", websiteController.deleteTestimonial);
router.get("/website/coaches", websiteController.adminCoaches);
router.put("/website/coaches/order", websiteController.reorderCoaches);
router.patch("/website/coaches/:id", websiteController.setCoachHidden);
router.get("/website/partners", websiteController.adminPartners);
router.post("/website/partners", websiteController.createPartner);
router.put("/website/partners/order", websiteController.reorderPartners);
router.patch("/website/partners/:id", websiteController.updatePartner);
router.delete("/website/partners/:id", websiteController.deletePartner);

export default router;
