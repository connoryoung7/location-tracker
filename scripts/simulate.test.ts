import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';

const SIMULATE = join(import.meta.dir, 'simulate.ts');

/** Runs the CLI without `.env`, as a clean checkout would. */
async function simulate(...args: string[]) {
  const child = Bun.spawn([process.execPath, '--no-env-file', SIMULATE, ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, exitCode };
}

describe('just simulate', () => {
  test('exits 0 and reports a match for the reference day', async () => {
    const { stdout, stderr, exitCode } = await simulate('reference-day', '--geofence=replay');
    expect(exitCode).toBe(0);
    expect(stderr).toContain('reference-day: matches');
    const result = JSON.parse(stdout);
    expect(result.isMatch).toBe(true);
    expect(result.actual.moves).toEqual([
      'R1 Home → Courts 08:00–08:20',
      'R1 Courts → Home 10:20–10:45',
    ]);
  });

  test('exits 1 with a diff for a scenario with a known issue', async () => {
    const { stdout, stderr, exitCode } = await simulate('boundary-drift', '--geofence=replay');
    expect(exitCode).toBe(1);
    expect(stderr).toContain('known issue #79');
    expect(stderr).toMatch(/\+ B1 exited Home \d\d:\d\d/);
    expect(JSON.parse(stdout).diff[0].section).toBe('areaEvents');
  });

  test('lists the scenarios, and rejects an unknown one', async () => {
    const listed = await simulate('list');
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toContain('reference-day');
    expect(listed.stdout).toContain('[known issue #79]');
    const unknown = await simulate('no-such-day');
    expect(unknown.exitCode).toBe(2);
    expect(unknown.stderr).toContain('No scenario called no-such-day');
  });

  test('prints payloads as JSON lines', async () => {
    const { stdout, exitCode } = await simulate('reference-day', '--payloads');
    expect(exitCode).toBe(0);
    const lines = stdout.trim().split('\n');
    expect(lines).toHaveLength(227);
    expect(JSON.parse(lines[0]!).payload.tid).toBe('R1');
  });
});

describe('just simulate <scenario> <url>', () => {
  type Received = { path: string; body: { tid?: string; userId?: string } };
  const received: Received[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const body = (await request.json()) as Received['body'];
      received.push({ path: new URL(request.url).pathname, body });
      return new Response(null, { status: 200 });
    },
  });
  afterAll(() => server.stop(true));

  test('posts the areas, then every fix, under sim- tracker IDs', async () => {
    const { stdout, exitCode } = await simulate('two-devices', `http://127.0.0.1:${server.port}`);
    expect(exitCode).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({
      areas: 3,
      sent: 300,
      failed: 0,
      statuses: { 200: 303 },
    });
    expect(received.slice(0, 3).map(({ path, body }) => `${path} ${body.userId}`)).toEqual([
      '/areas sim-P1',
      '/areas sim-P1',
      '/areas sim-P2',
    ]);
    expect(new Set(received.slice(3).map(({ path, body }) => `${path} ${body.tid}`))).toEqual(
      new Set(['/pub sim-P1', '/pub sim-P2']),
    );
  });
});
