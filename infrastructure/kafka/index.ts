import { jobStarted, jobUnavailable } from '@/infrastructure/jobs/jobStatusRecorder';
import { startWaterReminderProducer } from './waterReminderProducer';
import { startWaterReminderConsumer } from './waterReminderConsumer';
import { startWorkoutReminderProducer } from './workoutReminderProducer';
import { startWorkoutReminderConsumer } from './workoutReminderConsumer';
import { startMealReminderProducer } from './mealReminderProducer';
import { startMealReminderConsumer } from './mealReminderConsumer';
import { startChallengeReactionProducer } from './challengeReactionProducer';
import { startChallengeReactionConsumer } from './challengeReactionConsumer';

export * from './kafkaClient';
export * from './waterReminderProducer';
export * from './waterReminderConsumer';
export * from './workoutReminderProducer';
export * from './workoutReminderConsumer';
export * from './mealReminderProducer';
export * from './mealReminderConsumer';
export * from './challengeReactionProducer';
export * from './challengeReactionConsumer';

/**
 * Initializes and starts all Kafka producer and consumer pipelines with graceful connection handling.
 */
export async function startKafkaPipelines(): Promise<void> {
    // Water reminder pipeline
    try {
        await startWaterReminderProducer();
        await startWaterReminderConsumer();
        console.log('[Kafka] Water reminder pipeline started.');
        await jobStarted('water_reminders');
    } catch (err: any) {
        console.warn('[Kafka] Water reminder pipeline skipped (Kafka broker not reachable at localhost:9092)');
        await jobUnavailable('water_reminders', err);
    }

    // Workout reminder pipeline
    try {
        await startWorkoutReminderProducer();
        await startWorkoutReminderConsumer();
        console.log('[Kafka] Workout reminder pipeline started.');
        await jobStarted('workout_reminders');
    } catch (err: any) {
        console.warn('[Kafka] Workout reminder pipeline skipped (Kafka broker not reachable at localhost:9092)');
        await jobUnavailable('workout_reminders', err);
    }

    // Meal reminder pipeline
    try {
        await startMealReminderProducer();
        await startMealReminderConsumer();
        console.log('[Kafka] Meal reminder pipeline started.');
        await jobStarted('meal_reminders');
    } catch (err: any) {
        console.warn('[Kafka] Meal reminder pipeline skipped (Kafka broker not reachable at localhost:9092)');
        await jobUnavailable('meal_reminders', err);
    }

    // Challenge reactions pipeline
    try {
        await startChallengeReactionProducer();
        await startChallengeReactionConsumer();
        console.log('[Kafka] Challenge reaction pipeline started.');
    } catch (err: any) {
        console.warn('[Kafka] Challenge reaction pipeline skipped (Kafka broker not reachable at localhost:9092)');
    }
}
