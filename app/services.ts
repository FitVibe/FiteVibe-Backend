import { MongoDBDatabase } from "@/infrastructure/database/MongoDatabase";
import UserService from "./services/UserService";
import HomeService from "./services/HomeService";
import WaterService from "./services/WaterService";
import ChallengeService from "./services/ChallengeService";
import ChallengeCommunityService from "./services/ChallengeCommunityService";
import User from "@/infrastructure/database/models/userModel";
import Client from "@/infrastructure/database/models/clientModel";
import DailyLogin from "@/infrastructure/database/models/dailyLoginModel";
import UserSettings from "@/infrastructure/database/models/userSettingsModel";
import DrinkWaterTask from "@/infrastructure/database/models/drinkWaterTaskModel";
import DailyTasks from "@/infrastructure/database/models/dailyTasksModel";
import { MongoUserRepository } from "@/infrastructure/database/repositories/MongoUserRepository";
import { MongoDailyTrainingPlannerRepository } from "@/infrastructure/database/repositories/MongoDailyTrainingPlannerRepository";
import { MongoDailyMealsRepository } from "@/infrastructure/database/repositories/MongoDailyMealsRepository";
import { MongoMealRepository } from "@/infrastructure/database/repositories/MongoMealRepository";
import { MongoChallengeRepository } from "@/infrastructure/database/repositories/MongoChallengeRepository";
import { MongoUserChallengeRepository } from "@/infrastructure/database/repositories/MongoUserChallengeRepository";
import { MongoChallengeCommunityRepository } from "@/infrastructure/database/repositories/MongoChallengeCommunityRepository";
import { MongoNotificationRepository } from "@/infrastructure/database/repositories/MongoNotificationRepository";
import { MongoSubscriptionRepository } from "@/infrastructure/database/repositories/MongoSubscriptionRepository";
import NotificationService from "./services/NotificationService";
import SettingsService from "./services/SettingsService";
import SubscriptionService from "./services/SubscriptionService";
import { PaymentGatewayFactory } from "@/infrastructure/gateways/PaymentGatewayFactory";
import AuditService from "./services/AuditService";
import AdminUserService from "./services/AdminUserService";
import ContentChallengeService from "./services/ContentChallengeService";
import LibraryService from "./services/LibraryService";
import DailyPlanService from "./services/DailyPlanService";
import PaymentEventService from "./services/PaymentEventService";
import AdminSubscriptionService from "./services/AdminSubscriptionService";
import AdminCommunityService from "./services/AdminCommunityService";
import BroadcastService from "./services/BroadcastService";
import ReminderHealthService from "./services/ReminderHealthService";
import WebsiteService from "./services/WebsiteService";
import AdminStatsService from "./services/AdminStatsService";
import ArticleService from "./services/ArticleService";
import TestimonialService from "./services/TestimonialService";
import CoachProfileService from "./services/CoachProfileService";
import CoachMembersService from "./services/CoachMembersService";
import PartnerService from "./services/PartnerService";
import { sendPushBatch } from "@/infrastructure/firebase/firebaseAdmin";

const mongoDBInstance = new MongoDBDatabase();

export const userRepository = new MongoUserRepository();
export const mealRepository = new MongoMealRepository();
export const dailyTrainingPlannerRepository = new MongoDailyTrainingPlannerRepository();
export const dailyMealsRepository = new MongoDailyMealsRepository();
export const challengeRepository = new MongoChallengeRepository();
export const userChallengeRepository = new MongoUserChallengeRepository();
export const challengeCommunityRepository = new MongoChallengeCommunityRepository();
export const notificationRepository = new MongoNotificationRepository();
export const subscriptionRepository = new MongoSubscriptionRepository();

export const paymentGateway = PaymentGatewayFactory.getGateway();

export const userService = new UserService(mongoDBInstance, User, Client, UserSettings);
export const settingsService = new SettingsService(UserSettings, User);
export const waterService = new WaterService(mongoDBInstance, UserSettings, DrinkWaterTask, DailyTasks);
export const paymentEventService = new PaymentEventService(paymentGateway);
export const subscriptionService = new SubscriptionService(subscriptionRepository, userRepository, paymentGateway, paymentEventService);
export const auditService = new AuditService();
export const adminSubscriptionService = new AdminSubscriptionService(paymentGateway, auditService);
export const adminCommunityService = new AdminCommunityService(auditService);
export const reminderHealthService = new ReminderHealthService();
export const broadcastService = new BroadcastService(auditService, sendPushBatch);
export const websiteService = new WebsiteService(auditService);
export const adminStatsService = new AdminStatsService(adminSubscriptionService);
export const adminUserService = new AdminUserService(auditService, adminSubscriptionService, adminCommunityService, reminderHealthService, websiteService);
export const contentChallengeService = new ContentChallengeService(auditService);
export const libraryService = new LibraryService(auditService);
export const dailyPlanService = new DailyPlanService(auditService);
export const articleService = new ArticleService(auditService);
export const testimonialService = new TestimonialService(auditService);
export const coachProfileService = new CoachProfileService(auditService, articleService);
export const coachMembersService = new CoachMembersService();
export const partnerService = new PartnerService(auditService);

export const notificationService = new NotificationService(
    notificationRepository,
    userRepository
);

export const challengeService = new ChallengeService(
    challengeRepository,
    userChallengeRepository,
    userRepository
);

export const challengeCommunityService = new ChallengeCommunityService(
    challengeCommunityRepository,
    notificationService
);

export const homeService = new HomeService(
    mongoDBInstance,
    DailyLogin,
    dailyTrainingPlannerRepository,
    dailyMealsRepository,
    userRepository,
    waterService,
    challengeService,
    mealRepository
);