import { config as loadEnv } from 'dotenv';
import { z } from 'zod';

loadEnv();

const envSchema = z.object({
  DATABASE_URL: z.string().min(1).optional(),
  SLACK_BOT_TOKEN: z.string().optional(),
  SLACK_APP_TOKEN: z.string().optional(),
  SLACK_SIGNING_SECRET: z.string().optional(),
  SLACK_CHANNEL_INGEST: z.string().optional(),
  SLACK_CHANNEL_GRADES: z.string().optional(),
  SLACK_CHANNEL_GEN: z.string().optional(),
  SLACK_CHANNEL_STATS: z.string().optional(),
  SLACK_CHANNEL_OPS: z.string().optional(),
  SLACK_USER_BRYSON: z.string().optional(),
  SLACK_USER_GRAYSON: z.string().optional(),
  LOCAL_MEDIA_ROOT: z.string().default('./media'),
  GDRIVE_MEDIA_PATH: z.string().default('WorldFamousDJ/media'),
  GDRIVE_DATASETS_PATH: z.string().default('WorldFamousDJ/datasets'),
  WORKER_ID: z.string().default('local-dev'),
  WORKER_POLL_MS: z.coerce.number().default(5000),
});

export type AppConfig = z.infer<typeof envSchema>;

export const config: AppConfig = envSchema.parse(process.env);

export type ActorType = 'curator' | 'collaborator' | 'crowd' | 'system' | 'agent';

/** Map Slack user id → actor_type for training purity. */
export function actorTypeForSlackUser(userId: string | undefined): ActorType {
  if (!userId) return 'system';
  if (userId === config.SLACK_USER_BRYSON) return 'curator';
  if (userId === config.SLACK_USER_GRAYSON) return 'collaborator';
  return 'system';
}
