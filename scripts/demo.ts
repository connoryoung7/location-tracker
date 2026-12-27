/**
 * Starts the map app on a throwaway database holding a synthetic week, so the
 * UI can be tried without a phone or anyone's real history.
 *
 *   bun scripts/demo.ts
 *
 * Two made-up users, D1 and D2, live the seven days up to yesterday in this
 * machine's time zone: commutes, the gym, and a Saturday at the courts where
 * they meet. Every fix goes through ingestion (the same path as
 * `just simulate`), so the timeline, area events and moves are the real
 * output.
 *
 * Nothing is read from `.env` and nothing persistent is touched: the database
 * is a temporary file, Redis is a throwaway container (or, without Docker,
 * left out, which only degrades geofencing), lookups and notifications are
 * off. Ctrl-C stops the app and removes all of it.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Subprocess } from 'bun';
import { ScenarioRunner } from '@/test/scenarios/scenario-runner.ts';
import {
  buildScenarioDeliveries,
  type ObservationSegment,
  type Scenario,
  type ScenarioDevice,
  type ScenarioPlace,
} from '@/test/scenarios/scenario.ts';
import { isListening } from '@/test/is-listening.ts';
import {
  REDIS_IMAGE,
  ThrowawayContainers,
  findFreePort,
  isDockerRunning,
  waitForRedisReady,
  waitUntilReady,
} from './throwaway-containers.ts';

const DAYS = 7;

const PLACES: ScenarioPlace[] = [
  { name: 'Home', at: { x: 0, y: 0 }, radius: 100 },
  { name: 'Flat', at: { x: -1500, y: 2000 }, radius: 100 },
  { name: 'Work', at: { x: 4000, y: 3000 }, radius: 150 },
  { name: 'Studio', at: { x: -2500, y: 3500 }, radius: 120 },
  { name: 'Gym', at: { x: 1500, y: 2500 }, radius: 80 },
  { name: 'Courts', at: { x: 6000, y: 0 }, radius: 150 },
  // Clear of every route between the other places, so nobody drives through it.
  { name: 'Café', at: { x: 2000, y: 600 }, radius: 80 },
];

/** Five minutes between fixes while still, as OwnTracks' significant-changes mode roughly does. */
const STILL = { every: 300, jitter: 15 };

function stay(place: string, from: string, to: string): ObservationSegment {
  return { kind: 'stay', place, from, to, ...STILL };
}

function travel(from: string, to: string, departs: string, arrives: string): ObservationSegment {
  return { kind: 'travel', route: [from, to], from: departs, to: arrives };
}

/** D1: works Monday to Friday, the gym on Monday, Wednesday and Friday, the courts on Saturday. */
function firstUserDay(weekday: number): ObservationSegment[] {
  if (weekday === 6) {
    return [
      stay('Home', '08:00', '09:30'),
      travel('Home', 'Courts', '09:30', '09:50'),
      stay('Courts', '09:50', '11:50'),
      travel('Courts', 'Home', '11:50', '12:15'),
      stay('Home', '12:15', '22:00'),
    ];
  }
  if (weekday === 0) {
    return [
      stay('Home', '09:00', '14:00'),
      travel('Home', 'Café', '14:00', '14:15'),
      stay('Café', '14:15', '15:15'),
      travel('Café', 'Home', '15:15', '15:30'),
      stay('Home', '15:30', '21:00'),
    ];
  }
  const commute = [
    stay('Home', '06:30', '08:00'),
    travel('Home', 'Work', '08:00', '08:30'),
    stay('Work', '08:30', '17:30'),
  ];
  if (weekday % 2 === 1) {
    return [
      ...commute,
      travel('Work', 'Gym', '17:30', '17:50'),
      stay('Gym', '17:50', '19:00'),
      travel('Gym', 'Home', '19:00', '19:20'),
      stay('Home', '19:20', '23:00'),
    ];
  }
  return [...commute, travel('Work', 'Home', '17:30', '18:00'), stay('Home', '18:00', '23:00')];
}

/** D2: the studio on weekdays via the café on Tuesday and Thursday, the courts on Saturday. */
function secondUserDay(weekday: number): ObservationSegment[] {
  if (weekday === 6) {
    return [
      stay('Flat', '08:30', '09:25'),
      travel('Flat', 'Courts', '09:25', '09:55'),
      stay('Courts', '09:55', '11:45'),
      travel('Courts', 'Café', '11:45', '12:00'),
      stay('Café', '12:00', '13:00'),
      travel('Café', 'Flat', '13:00', '13:20'),
      stay('Flat', '13:20', '22:00'),
    ];
  }
  if (weekday === 0) return [stay('Flat', '09:00', '21:00')];
  const toStudio =
    weekday === 2 || weekday === 4
      ? [
          travel('Flat', 'Café', '08:30', '08:45'),
          stay('Café', '08:45', '09:15'),
          travel('Café', 'Studio', '09:15', '09:40'),
        ]
      : [travel('Flat', 'Studio', '08:30', '08:50'), stay('Studio', '08:50', '09:40')];
  return [
    stay('Flat', '07:00', '08:30'),
    ...toStudio,
    stay('Studio', '09:40', '17:00'),
    travel('Studio', 'Flat', '17:00', '17:20'),
    stay('Flat', '17:20', '23:00'),
  ];
}

/** `YYYY-MM-DD` for `daysAgo` calendar days before today, in `timeZone`. */
function localDate(daysAgo: number, timeZone: string): string {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());
  const day = new Date(`${today}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() - daysAgo);
  return day.toISOString().slice(0, 10);
}

function demoDay(date: string, timeZone: string, seed: number): Scenario {
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  const devices: ScenarioDevice[] = [
    {
      tid: 'D1',
      areas: ['Home', 'Work', 'Gym', 'Courts', 'Café'],
      timeline: firstUserDay(weekday),
    },
    { tid: 'D2', areas: ['Flat', 'Studio', 'Courts', 'Café'], timeline: secondUserDay(weekday) },
  ];
  return {
    name: `demo-${date}`,
    summary: 'A day of the demo week',
    timeZone,
    date,
    seed,
    places: PLACES,
    devices,
    expected: { areaEvents: [] },
  };
}

async function seed(dbPath: string, timeZone: string): Promise<{ fixes: number; events: number }> {
  const days = Array.from({ length: DAYS }, (_, i) =>
    demoDay(localDate(DAYS - i, timeZone), timeZone, 100 + i),
  );
  const runner = await ScenarioRunner.open({ geofence: { kind: 'replay' }, dbPath });
  try {
    // Every day has the same areas; they must all be in place before the first fix.
    await runner.addScenario(days[0]!);
    let fixes = 0;
    for (const day of days) {
      const deliveries = buildScenarioDeliveries(day);
      await runner.deliver(deliveries);
      fixes += deliveries.length;
    }
    if (runner.errors.length) throw new Error(`Seeding logged errors: ${runner.errors.join('; ')}`);
    const { areaEvents } = await runner.outcome(days[0]!, days[0]!.date);
    return { fixes, events: areaEvents.length };
  } finally {
    await runner.close();
  }
}

/** Only what the app needs: none of `.env`, so no Postgres or real Redis can be picked up. */
function appEnvironment(overrides: Record<string, string>): Record<string, string> {
  const passthrough = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'TERM', 'TZ'];
  const env: Record<string, string> = {};
  for (const key of passthrough) if (process.env[key]) env[key] = process.env[key]!;
  return { ...env, ...overrides };
}

const repoRoot = join(import.meta.dir, '..');
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const workDir = await mkdtemp(join(tmpdir(), 'location-tracker-demo-'));
const dbPath = join(workDir, 'demo.db');
const containers = new ThrowawayContainers('location-tracker-demo');
let app: Subprocess | undefined;

async function cleanUp(): Promise<void> {
  app?.kill();
  await app?.exited;
  await containers.removeAll();
  await rm(workDir, { recursive: true, force: true });
}
containers.removeOnSignal(async () => {
  app?.kill();
  await app?.exited;
  await rm(workDir, { recursive: true, force: true });
});

let exitCode = 1;
try {
  const { fixes, events } = await seed(dbPath, timeZone);
  console.warn(`Seeded ${fixes} fixes and ${events} area events for D1 and D2 (${timeZone})`);

  // A closed port when there's no Docker: the app then serves areas from the store.
  let redisUrl = `redis://127.0.0.1:${findFreePort()}`;
  if (await isDockerRunning()) {
    redisUrl = `redis://127.0.0.1:${await containers.run('redis', REDIS_IMAGE, 6379)}`;
    await waitForRedisReady(redisUrl);
  } else {
    console.warn('Docker is not running, so the demo runs without Redis (geofencing is off)');
  }

  const appPort = findFreePort();
  app = Bun.spawn([process.execPath, '--no-env-file', 'src/entrypoints/main.ts', 'app'], {
    cwd: repoRoot,
    env: appEnvironment({
      NODE_ENV: 'development',
      APP_PORT: String(appPort),
      DB_PATH: dbPath,
      // Throwaway: nothing the demo stores is encrypted.
      ENCRYPTION_KEY: crypto.randomUUID().replaceAll('-', ''),
      REDIS_URL: redisUrl,
      OVERPASS_URL: '',
      NTFY_TOPIC: '',
    }),
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const listening = waitUntilReady('The map app', async () => {
    if (!(await isListening(`http://127.0.0.1:${appPort}`, appPort))) {
      throw new Error('not listening yet');
    }
  }).then(() => 'listening' as const);
  if ((await Promise.race([listening, app.exited.then(() => 'exited' as const)])) === 'exited') {
    throw new Error('The map app exited before it started listening');
  }
  console.warn(
    `\nDemo running at http://localhost:${appPort}. Ctrl-C stops it and removes its data.\n`,
  );
  exitCode = await app.exited;
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
} finally {
  await cleanUp();
}
process.exit(exitCode);
