import { isListening } from '@/test/is-listening.ts';

/**
 * The throwaway Redis and Postgres the integration suites run against.
 *
 * A suite that needs one wraps itself in `describe.skipIf(!redisTestUrl)` (or
 * `postgresTestUrl`). Locally, a missing service skips its suites with a
 * notice, so `just check` passes on a clean checkout. With
 * `REQUIRE_TEST_SERVICES=1`, as in CI and `just test-integration`, a missing
 * service fails the run instead, so no suite is ever skipped unnoticed.
 *
 * Each service has its own variable, never `REDIS_URL` or the `POSTGRES_*`
 * settings: Bun loads `.env` into tests, and these suites flush whatever they
 * connect to.
 */

/** Database 1, so the suites' FLUSHDB can't wipe a dev Redis on database 0. */
const DEFAULT_TEST_REDIS_URL = 'redis://localhost:6379/1';
const NOTICE_KEY = Symbol.for('location-tracker.test-services.notice');

const isServiceRequired = ['1', 'true'].includes(process.env.REQUIRE_TEST_SERVICES ?? '');

/** Says once per run which suites are skipped and how to run them. */
function reportSkipped(service: string, reason: string): void {
  if (isServiceRequired) {
    throw new Error(`${service} is required (REQUIRE_TEST_SERVICES=1) but ${reason}`);
  }
  const notices = ((globalThis as Record<symbol, Set<string>>)[NOTICE_KEY] ??= new Set());
  if (notices.has(service)) return;
  notices.add(service);
  console.warn(
    `Skipping ${service}-backed tests: ${reason}. Run \`just test-integration\` to include them.`,
  );
}

async function findTestRedis(): Promise<string | undefined> {
  const configured = process.env.TEST_REDIS_URL?.trim();
  // A configured URL is used as is, so a Redis that is down fails loudly.
  if (configured) return configured;
  if (await isListening(DEFAULT_TEST_REDIS_URL, 6379)) return DEFAULT_TEST_REDIS_URL;
  reportSkipped('Redis', `nothing is listening at ${DEFAULT_TEST_REDIS_URL}`);
  return undefined;
}

function findTestPostgres(): string | undefined {
  const configured = process.env.TEST_POSTGRES_URL?.trim();
  if (configured) return configured;
  reportSkipped('Postgres', 'TEST_POSTGRES_URL is not set');
  return undefined;
}

/** Where the Redis-backed suites connect, or undefined when they should skip. */
export const redisTestUrl: string | undefined = await findTestRedis();

/**
 * A throwaway Postgres database for the Postgres-backed suites, or undefined
 * when they should skip. The suites truncate its tables.
 */
export const postgresTestUrl: string | undefined = findTestPostgres();
