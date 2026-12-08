import { z } from 'zod';

const SECRETBOX_KEY_BYTES = 32;

function encryptionKeyByteLength(encryptionKey: string): number | undefined {
  try {
    return Buffer.from(btoa(encryptionKey), 'base64').length;
  } catch {
    return undefined;
  }
}

/** The characters ntfy accepts in a topic name. */
const NTFY_TOPIC_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

function isHttpUrl(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol } = new URL(url);
  return protocol === 'http:' || protocol === 'https:';
}

/** Trims a value and treats blank as unset. */
function blankToUndefined(value: string | undefined): string | undefined {
  return value?.trim() || undefined;
}

const ConfigSchema = z.object({
  NODE_ENV: z.enum(['production', 'development']).default('development'),
  PORT: z.coerce
    .number()
    .min(1024, 'PORT must be >= 1024 (non-privileged)')
    .max(65535)
    .default(3001),
  APP_PORT: z.coerce
    .number()
    .min(1024, 'APP_PORT must be >= 1024 (non-privileged)')
    .max(65535)
    .default(3002),
  DB_PATH: z.string().default('location-tracker.db'),
  MQTT_BROKER_URL: z.string().default('mqtt://localhost:1883'),
  POSTGRES_HOST: z.string().default('localhost'),
  POSTGRES_PORT: z.coerce.number().default(5432),
  POSTGRES_USER: z.string().default('location_tracker'),
  POSTGRES_PASSWORD: z.string().optional(),
  POSTGRES_DB: z.string().default('location_tracker'),
  // Encryption key should be stored as UTF-16, not as a base64 encoded string
  ENCRYPTION_KEY: z
    .string()
    .min(1, 'ENCRYPTION_KEY is required')
    .refine((key) => encryptionKeyByteLength(key) === SECRETBOX_KEY_BYTES, {
      message: `ENCRYPTION_KEY must be ${SECRETBOX_KEY_BYTES} bytes`,
    }),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  GEOFENCE_EXIT_THRESHOLD_SECONDS: z.coerce.number().default(60),
  // The public instance, whose usage policy asks for modest, sequential use.
  // An empty value turns nearby-place lookups off.
  OVERPASS_URL: z
    .string()
    .default('https://overpass-api.de/api/interpreter')
    .transform((url) => url.trim() || undefined),
  // ntfy push notifications for route rules. A blank topic turns them off.
  NTFY_URL: z
    .string()
    .trim()
    .default('https://ntfy.sh')
    .refine(isHttpUrl, { message: 'NTFY_URL must be an http(s) URL' }),
  NTFY_TOPIC: z
    .string()
    .optional()
    .transform(blankToUndefined)
    .refine((topic) => topic === undefined || NTFY_TOPIC_PATTERN.test(topic), {
      message: 'NTFY_TOPIC must be 1 to 64 letters, digits, underscores or hyphens',
    }),
  NTFY_TOKEN: z.string().optional().transform(blankToUndefined),
});

export type Config = {
  nodeEnv: 'production' | 'development';
  port: number;
  appPort: number;
  dbPath: string;
  mqttBrokerUrl: string;
  postgresHost: string;
  postgresPort: number;
  postgresUser: string;
  postgresPassword?: string;
  postgresDb: string;
  encryptionKey: string;
  redisUrl: string;
  geofenceExitThresholdSeconds: number;
  /** Where visited places are looked up; undefined when lookups are turned off. */
  overpassUrl?: string;
  /** Where route rule notifications are pushed; undefined when ntfy is turned off. */
  ntfy?: NtfyConfig;
};

export type NtfyConfig = {
  /** The ntfy server, such as `https://ntfy.sh`. */
  url: string;
  topic: string;
  /** An access token, sent as a bearer token; undefined for an open topic. */
  token?: string;
};

export function loadConfig(): Config {
  const {
    NODE_ENV,
    PORT,
    APP_PORT,
    DB_PATH,
    MQTT_BROKER_URL,
    POSTGRES_HOST,
    POSTGRES_PORT,
    POSTGRES_USER,
    POSTGRES_PASSWORD,
    POSTGRES_DB,
    ENCRYPTION_KEY,
    REDIS_URL,
    GEOFENCE_EXIT_THRESHOLD_SECONDS,
    OVERPASS_URL,
    NTFY_URL,
    NTFY_TOPIC,
    NTFY_TOKEN,
  } = process.env;
  const env = ConfigSchema.parse({
    NODE_ENV,
    PORT,
    APP_PORT,
    DB_PATH,
    MQTT_BROKER_URL,
    POSTGRES_HOST,
    POSTGRES_PORT,
    POSTGRES_USER,
    POSTGRES_PASSWORD,
    POSTGRES_DB,
    ENCRYPTION_KEY,
    REDIS_URL,
    GEOFENCE_EXIT_THRESHOLD_SECONDS,
    OVERPASS_URL,
    NTFY_URL,
    NTFY_TOPIC,
    NTFY_TOKEN,
  });
  return {
    nodeEnv: env.NODE_ENV,
    port: env.PORT,
    appPort: env.APP_PORT,
    dbPath: env.DB_PATH,
    mqttBrokerUrl: env.MQTT_BROKER_URL,
    postgresHost: env.POSTGRES_HOST,
    postgresPort: env.POSTGRES_PORT,
    postgresUser: env.POSTGRES_USER,
    postgresPassword: env.POSTGRES_PASSWORD,
    postgresDb: env.POSTGRES_DB,
    encryptionKey: env.ENCRYPTION_KEY,
    redisUrl: env.REDIS_URL,
    geofenceExitThresholdSeconds: env.GEOFENCE_EXIT_THRESHOLD_SECONDS,
    overpassUrl: env.OVERPASS_URL,
    ntfy:
      env.NTFY_TOPIC === undefined
        ? undefined
        : { url: env.NTFY_URL, topic: env.NTFY_TOPIC, token: env.NTFY_TOKEN },
  };
}
