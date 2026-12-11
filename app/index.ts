// '@/…' imports resolve through tsconfig-paths in development (nodemon/ts-node) and through
// module-alias in production (`npm start` runs node -r module-alias/register). Registering
// module-alias here as well sent development imports to the stale compiled code in dist/.
import express from 'express';
import fileUpload from 'express-fileupload';
import session from 'express-session';
import passport from 'passport';
import apiRouter from "./routes/index";
import 'dotenv/config';
import "@/infrastructure/database/models";
import "@/infrastructure/passport_js/passport.config";
import { initMinioBucket } from "@/infrastructure/minio/minioClient";
import { startKafkaPipelines } from "@/infrastructure/kafka";
import { startCronJobs } from "@/infrastructure/cron";

import { subscriptionController } from "./controllers";
import { adminSubscriptionService } from "./services";
import { startFreeAccessJob } from "./jobs/freeAccessJob";

const app = express();
const port = process.env.PORT || 3000;

// Stripe Webhook MUST receive the raw unparsed Buffer for signature verification
app.post(
    '/api/subscriptions/webhook',
    express.raw({ type: 'application/json' }),
    subscriptionController.handleWebhook
);

// Upload size ceiling for any route; /api/uploads applies tighter per-type limits.
app.use(fileUpload({ limits: { fileSize: 100 * 1024 * 1024 }, abortOnLimit: true }));
app.use(express.json());

app.use(session({
    secret: process.env.SESSION_SECRET || 'fitvibe_secret_key',
    resave: false,
    saveUninitialized: false,
}));
app.use(passport.initialize());
app.use(passport.session());

app.use('/api', apiRouter);

app.get('/', (req, res) => {
    res.send('FitVibe API Server is running!');
});

app.listen(port, async () => {
    console.log(`Server listening on port ${port}`);

    // Initialize MinIO S3 bucket
    await initMinioBucket();

    // Start all system background cron jobs
    startCronJobs();
    startFreeAccessJob(adminSubscriptionService);

    // Start all Kafka notification pipelines
    await startKafkaPipelines();
});