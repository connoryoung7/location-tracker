import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import type { Server } from 'node:http';
import { createAppServer } from '@/infrastructure/http/app-server.ts';
import { runMigrations } from '@/infrastructure/persistence/migrate.ts';
import { SqliteAreaCategoryRepository } from '@/repository/area-category-repository/sqlite.repository.ts';
import { SqliteAreaRepository } from '@/repository/area-repository/sqlite.repository.ts';
import { SqliteLocationRepository } from '@/repository/location-repository/sqlite.repository.ts';
import { SqliteRouteRuleRepository } from '@/repository/route-rule-repository/sqlite.repository.ts';
import { mockLogger, mockMetricsCollector } from '@/test/mocks.ts';
import { buildArea, buildRouteRule } from '@/test/factories.ts';

// Real SQLite repositories, so ownership checks and what gets stored are
// exercised end to end.
let db: Database;
let areas: SqliteAreaRepository;
let rules: SqliteRouteRuleRepository;
let locations: SqliteLocationRepository;
let server: Server;
let baseUrl: string;

beforeAll(async () => {
  db = new Database(':memory:');
  runMigrations(db);
  areas = new SqliteAreaRepository(db);
  rules = new SqliteRouteRuleRepository(db);
  locations = new SqliteLocationRepository(db);
  const app = createAppServer({
    areaRepo: areas,
    areaCategories: new SqliteAreaCategoryRepository(db),
    areaEvents: locations,
    tripHistory: locations,
    routeRules: rules,
    users: { listUserIds: async () => ['AB', 'CD'] },
    logger: mockLogger(),
    metrics: mockMetricsCollector(),
  });
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(() => {
  server.close();
  db.close();
});

beforeEach(async () => {
  db.run('DELETE FROM areas');
  db.run('DELETE FROM route_rules');
  db.run('DELETE FROM route_rule_firings');
  db.run('DELETE FROM area_events');
  for (const [id, name] of [
    ['home', 'Home'],
    ['gym', 'Gym'],
    ['work', 'Work'],
  ]) {
    await areas.addArea(buildArea({ id, name }));
  }
  await areas.addArea(buildArea({ id: 'cd-home', userId: 'CD', name: 'Their home' }));
});

/** A JSON API call, as a script or curl would make it. */
async function json(method: string, path: string, body?: unknown) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

/** A form post, as htmx sends one from the page: repeated fields for the steps. */
async function form(method: string, path: string, fields: [string, string][] = []) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });
  return { status: res.status, html: await res.text() };
}

describe('GET /fragments/rules', () => {
  test('prompts for a user, and rejects an invalid one', async () => {
    const missing = await fetch(`${baseUrl}/fragments/rules`);
    expect(await missing.text()).toContain('Select a user above');

    const invalid = await fetch(`${baseUrl}/fragments/rules?userId=${'x'.repeat(65)}`);
    expect(invalid.status).toBe(422);
  });

  test("lists the user's rules with when each last fired, in the viewer's zone", async () => {
    await rules.addRule(buildRouteRule({ id: 'r1', steps: ['home', 'gym', 'work'], maxStops: 2 }));
    await rules.addRule(buildRouteRule({ id: 'r2', name: 'Off one', isEnabled: false }));
    await rules.recordFiring({ ruleId: 'r1', userId: 'AB', arrivedAt: 1_700_000_000, firedAt: 1 });

    const res = await fetch(`${baseUrl}/fragments/rules?userId=AB&tz=America/New_York`);
    const html = await res.text();

    expect(res.status).toBe(200);
    expect(html).toContain('Home → Gym → Work');
    expect(html).toContain('Up to 2 stops between steps');
    expect(html).toContain('Last fired Tue, Nov 14, 5:13 PM');
    expect(html).toContain('>Turn on</button>');
    // The new-rule form offers the user's own areas only.
    expect(html).toContain('<option value="gym">Gym</option>');
    expect(html).not.toContain('Their home');
  });

  test('asks for two areas before offering the form', async () => {
    db.run("DELETE FROM areas WHERE id != 'home'");

    const html = await (await fetch(`${baseUrl}/fragments/rules?userId=AB`)).text();

    expect(html).toContain('Save at least two areas');
    expect(html).not.toContain('id="rule-add"');
  });

  test('escapes rule and area names', async () => {
    await areas.addArea(buildArea({ id: 'evil', name: '<img src=x onerror=alert(1)>' }));
    await rules.addRule(buildRouteRule({ name: '<script>x</script>', steps: ['evil', 'home'] }));

    const html = await (await fetch(`${baseUrl}/fragments/rules?userId=AB`)).text();

    expect(html).not.toContain('<script>x</script>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
  });
});

describe('POST /rules', () => {
  test('creates a rule from the form, dropping unused steps', async () => {
    const res = await form('POST', '/rules', [
      ['userId', 'AB'],
      ['name', 'Morning'],
      ['steps', 'home'],
      ['steps', 'gym'],
      ['steps', 'work'],
      ['steps', ''],
      ['maxStops', '1'],
      ['withinMinutes', '90'],
    ]);

    expect(res.status).toBe(200);
    expect(res.html).toContain('Morning');
    expect(await rules.listRules('AB')).toEqual([
      expect.objectContaining({
        name: 'Morning',
        steps: ['home', 'gym', 'work'],
        maxStops: 1,
        withinSeconds: 5_400,
        isEnabled: true,
      }),
    ]);
  });

  test('a blank time limit and stop count mean none', async () => {
    const res = await json('POST', '/rules', {
      userId: 'AB',
      name: 'Home again',
      steps: ['work', 'home'],
      maxStops: '',
      withinMinutes: '',
    });

    expect(res.status).toBe(201);
    expect(await rules.getRule('AB', res.body.id)).toMatchObject({
      maxStops: 0,
      withinSeconds: null,
    });
  });

  test('rejects invalid rules with the reason, and fills the form back in', async () => {
    const tooFew = await form('POST', '/rules', [
      ['userId', 'AB'],
      ['name', 'Just one'],
      ['steps', 'home'],
    ]);
    expect(tooFew.status).toBe(422);
    expect(tooFew.html).toContain('Choose at least two areas');
    expect(tooFew.html).toContain('value="Just one"');
    expect(tooFew.html).toContain('<option value="home" selected>');

    const repeated = await json('POST', '/rules', {
      userId: 'AB',
      name: 'x',
      steps: ['home', 'home'],
    });
    expect(repeated.status).toBe(422);
    expect(repeated.body.error).toContain('two steps in a row');

    const tooManyStops = await json('POST', '/rules', {
      userId: 'AB',
      name: 'x',
      steps: ['home', 'work'],
      maxStops: 11,
    });
    expect(tooManyStops.status).toBe(422);

    expect(await rules.listRules('AB')).toEqual([]);
  });

  test("rejects another user's area as a step", async () => {
    const res = await json('POST', '/rules', {
      userId: 'AB',
      name: 'Sneaky',
      steps: ['home', 'cd-home'],
    });

    expect(res.status).toBe(422);
    expect(res.body.error).toContain("this user's list");
    expect(await rules.listRules('AB')).toEqual([]);
  });

  test('rejects a second rule for the same route, naming the first', async () => {
    await rules.addRule(buildRouteRule({ name: 'Commute', steps: ['home', 'work'] }));

    const res = await form('POST', '/rules', [
      ['userId', 'AB'],
      ['name', 'Home → Work'],
      ['steps', 'home'],
      ['steps', 'work'],
    ]);

    expect(res.status).toBe(422);
    expect(res.html).toContain('already a rule for this route: &quot;Commute&quot;');
    expect(await rules.listRules('AB')).toHaveLength(1);
  });
});

describe('PATCH /rules/:userId/:ruleId', () => {
  test('turns a rule off and on', async () => {
    await rules.addRule(buildRouteRule({ id: 'r1' }));

    const off = await form('PATCH', '/rules/AB/r1', [['isEnabled', 'false']]);
    expect(off.status).toBe(200);
    expect(off.html).toContain('>Turn on</button>');
    expect((await rules.getRule('AB', 'r1'))!.isEnabled).toBe(false);

    await form('PATCH', '/rules/AB/r1', [['isEnabled', 'true']]);
    expect((await rules.getRule('AB', 'r1'))!.isEnabled).toBe(true);
  });

  test('edits the name and limits; a blank time limit removes it', async () => {
    await rules.addRule(buildRouteRule({ id: 'r1', withinSeconds: 3_600 }));

    await form('PATCH', '/rules/AB/r1', [
      ['name', 'Renamed'],
      ['maxStops', '3'],
      ['withinMinutes', ''],
    ]);

    expect(await rules.getRule('AB', 'r1')).toMatchObject({
      name: 'Renamed',
      steps: ['home', 'work'],
      maxStops: 3,
      withinSeconds: null,
      isEnabled: true,
    });
  });

  test('leaves the time limit alone when it is not sent', async () => {
    await rules.addRule(buildRouteRule({ id: 'r1', withinSeconds: 3_600 }));

    await json('PATCH', '/rules/AB/r1', { name: 'Renamed' });

    expect((await rules.getRule('AB', 'r1'))!.withinSeconds).toBe(3_600);
  });

  test("can't change another user's rule, or point a rule at their areas", async () => {
    await rules.addRule(buildRouteRule({ id: 'r1' }));

    expect((await json('PATCH', '/rules/CD/r1', { name: 'Mine now' })).status).toBe(404);
    expect((await json('PATCH', '/rules/AB/r1', { steps: ['home', 'cd-home'] })).status).toBe(422);
    expect((await json('PATCH', '/rules/AB/r1', {})).status).toBe(422);
    expect(await rules.getRule('AB', 'r1')).toEqual(buildRouteRule({ id: 'r1' }));
  });
});

describe('DELETE /rules/:userId/:ruleId', () => {
  test("deletes the user's own rule only", async () => {
    await rules.addRule(buildRouteRule({ id: 'r1' }));

    expect((await json('DELETE', '/rules/CD/r1')).status).toBe(404);
    const res = await form('DELETE', '/rules/AB/r1');
    expect(res.status).toBe(200);
    expect(res.html).toContain('No route rules yet');
    expect(await rules.listRules('AB')).toEqual([]);
  });
});

describe('moves panel', () => {
  test('each move offers Notify me, which sets up a rule for it', async () => {
    const event = { userId: 'AB', lat: 0, lon: 0 };
    const now = Math.floor(Date.now() / 1000);
    locations.saveAreaEvent({ ...event, _type: 'area.entered', areaId: 'home', tst: now - 300 });
    locations.saveAreaEvent({ ...event, _type: 'area.exited', areaId: 'home', tst: now - 200 });
    locations.saveAreaEvent({ ...event, _type: 'area.entered', areaId: 'work', tst: now - 100 });

    const html = await (await fetch(`${baseUrl}/fragments/moves?userId=AB`)).text();
    expect(html).toContain('class="move-notify" hx-post="/rules" hx-target="#rules"');
    expect(html).toContain('<input type="hidden" name="name" value="Home → Work" />');

    const res = await form('POST', '/rules', [
      ['userId', 'AB'],
      ['name', 'Home → Work'],
      ['steps', 'home'],
      ['steps', 'work'],
    ]);
    expect(res.status).toBe(200);
    expect(await rules.listRules('AB')).toEqual([
      expect.objectContaining({ steps: ['home', 'work'], maxStops: 0 }),
    ]);
  });
});
