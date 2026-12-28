/**
 * Runs the whole test suite, Redis- and Postgres-backed suites included,
 * against throwaway containers, then removes them.
 *
 *   bun scripts/test-integration.ts [bun test arguments…]
 *
 * The containers listen on free ports and have unique names, so several
 * worktrees can run this side by side. `REQUIRE_TEST_SERVICES=1` makes a suite
 * that would skip fail instead. The exit code is `bun test`'s.
 */
import { SQL } from 'bun';
import {
  POSTGRES_IMAGE,
  REDIS_IMAGE,
  ThrowawayContainers,
  isDockerRunning,
  waitForRedisReady,
  waitUntilReady,
} from './throwaway-containers.ts';

const containers = new ThrowawayContainers('location-tracker-test');
containers.removeOnSignal();

let exitCode = 1;
try {
  if (!(await isDockerRunning())) {
    throw new Error('Docker is not running; it is needed for the throwaway Redis and Postgres');
  }
  const redisPort = await containers.run('redis', REDIS_IMAGE, 6379);
  const postgresPort = await containers.run('postgres', POSTGRES_IMAGE, 5432, {
    POSTGRES_PASSWORD: 'test',
    POSTGRES_DB: 'location_tracker_test',
  });
  const redisUrl = `redis://127.0.0.1:${redisPort}/1`;
  const postgresUrl = `postgres://postgres:test@127.0.0.1:${postgresPort}/location_tracker_test`;

  await waitForRedisReady(redisUrl);
  // Over TCP from the host: the image's init-time server only listens on a socket.
  await waitUntilReady('Postgres', async () => {
    const sql = new SQL(postgresUrl);
    try {
      await sql`SELECT 1`;
    } finally {
      await sql.close();
    }
  });
  console.warn(`Redis on ${redisPort}, Postgres on ${postgresPort}; running the suite`);

  const tests = Bun.spawn([process.execPath, 'test', ...process.argv.slice(2)], {
    env: {
      ...process.env,
      TEST_REDIS_URL: redisUrl,
      TEST_POSTGRES_URL: postgresUrl,
      REQUIRE_TEST_SERVICES: '1',
    },
    stdio: ['inherit', 'inherit', 'inherit'],
  });
  exitCode = await tests.exited;
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
} finally {
  await containers.removeAll();
}
process.exit(exitCode);
