import { $, RedisClient } from 'bun';

/** The Redis image CI runs as a service. */
export const REDIS_IMAGE = 'redis:7-alpine';
/** The Postgres image CI runs as a service. */
export const POSTGRES_IMAGE = 'postgres:17-alpine';
const READY_TIMEOUT_MS = 60_000;

/** A port nothing is listening on right now. */
export function findFreePort(): number {
  const listener = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
  const { port } = listener;
  listener.stop(true);
  return port;
}

export async function isDockerRunning(): Promise<boolean> {
  return (await $`docker info`.quiet().nothrow()).exitCode === 0;
}

/** Retries `probe` until it succeeds or a minute passes. */
export async function waitUntilReady(name: string, probe: () => Promise<unknown>): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  for (;;) {
    try {
      await probe();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw new Error(`${name} did not become ready: ${error}`);
      await Bun.sleep(250);
    }
  }
}

/** Waits until a Redis answers PING. */
export function waitForRedisReady(url: string): Promise<void> {
  return waitUntilReady('Redis', async () => {
    const redis = new RedisClient(url, { maxRetries: 0 });
    try {
      await redis.send('PING', []);
    } finally {
      redis.close();
    }
  });
}

/**
 * Containers started for one run, each with a unique name and a free host
 * port bound to 127.0.0.1, so several worktrees can run side by side.
 * `removeAll` removes them; `removeOnSignal` also does on Ctrl-C.
 */
export class ThrowawayContainers {
  private started: string[] = [];
  private suffix = crypto.randomUUID().slice(0, 8);

  constructor(private namePrefix: string) {}

  /** Starts a container and returns the host port its `containerPort` is published on. */
  async run(
    service: string,
    image: string,
    containerPort: number,
    env: Record<string, string> = {},
  ): Promise<number> {
    const name = `${this.namePrefix}-${service}-${this.suffix}`;
    const port = findFreePort();
    const envArgs = Object.entries(env).flatMap(([key, value]) => ['-e', `${key}=${value}`]);
    await $`docker run -d --rm --name ${name} -p 127.0.0.1:${port}:${containerPort} ${envArgs} ${image}`.quiet();
    this.started.push(name);
    return port;
  }

  async removeAll(): Promise<void> {
    for (const name of this.started.splice(0)) await $`docker rm -f ${name}`.quiet().nothrow();
  }

  /** Removes the containers and exits on SIGINT or SIGTERM, after `beforeExit`. */
  removeOnSignal(beforeExit: () => void | Promise<void> = () => {}): void {
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      process.on(signal, async () => {
        await beforeExit();
        await this.removeAll();
        process.exit(130);
      });
    }
  }
}
