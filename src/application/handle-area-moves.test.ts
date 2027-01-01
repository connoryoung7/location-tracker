import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { buildAreaMoveGraph } from '@/application/build-area-move-graph.ts';
import { handleAreaMoves, type HandleAreaMovesDeps } from '@/application/handle-area-moves.ts';
import type { GeofenceEvent } from '@/domain/events.ts';
import type { AreaMove } from '@/domain/types.ts';
import { NtfyNotificationSender } from '@/infrastructure/notifications/ntfy.notification-sender.ts';
import { runMigrations } from '@/infrastructure/persistence/migrate.ts';
import { SqliteLocationRepository } from '@/repository/location-repository/sqlite.repository.ts';
import { SqliteRouteRuleRepository } from '@/repository/route-rule-repository/sqlite.repository.ts';
import { buildArea, buildRouteRule } from '@/test/factories.ts';
import {
  mockAreaRepository,
  mockEventPublisher,
  mockLogger,
  mockNotificationSender,
} from '@/test/mocks.ts';

const AREAS = [
  buildArea({ id: 'home', name: 'Home' }),
  buildArea({ id: 'gym', name: 'Gym' }),
  buildArea({ id: 'work', name: 'Work' }),
  buildArea({ id: 'cafe', name: 'Cafe' }),
  // Around Home, sharing its centre.
  buildArea({ id: 'neighbourhood', name: 'Neighbourhood', radius: 1_000 }),
];

/** Meters per degree of latitude, on the sphere the geofence measures on. */
const METERS_PER_DEGREE = (6372797.560856 * Math.PI) / 180;

/** Stores one of the user's fixes, `meters` due north of Home's centre. */
function saveFixNorthOfHome(meters: number, tst: number) {
  const home = AREAS[0]!;
  locations.saveLocation({
    _type: 'location',
    tid: 'AB',
    lat: home.lat + meters / METERS_PER_DEGREE,
    lon: home.lon,
    tst,
    acc: 10,
  });
}

function fix(tst: number, ...changes: [type: 'entered' | 'exited', areaId: string][]) {
  return changes.map(
    ([type, areaId]): GeofenceEvent => ({
      _type: `area.${type}`,
      userId: 'AB',
      areaId,
      lat: 0,
      lon: 0,
      tst,
    }),
  );
}

let db: Database;
let locations: SqliteLocationRepository;
let routeRules: SqliteRouteRuleRepository;
let deps: HandleAreaMovesDeps & {
  eventPublisher: ReturnType<typeof mockEventPublisher>;
  notificationSender: ReturnType<typeof mockNotificationSender>;
};

beforeEach(() => {
  db = new Database(':memory:');
  runMigrations(db);
  locations = new SqliteLocationRepository(db);
  routeRules = new SqliteRouteRuleRepository(db);
  const areaRepo = mockAreaRepository();
  areaRepo.listAreas.mockImplementation(() => Promise.resolve(AREAS));
  deps = {
    areaEvents: locations,
    locations,
    areaRepo,
    routeRules,
    eventPublisher: mockEventPublisher(),
    notificationSender: mockNotificationSender(),
    logger: mockLogger(),
    now: () => 1_000_000,
  };
});

afterEach(() => {
  db.close();
});

/** What ingestion does for each fix: store its events, then handle the moves. */
async function ingest(events: GeofenceEvent[]): Promise<AreaMove[]> {
  for (const event of events) locations.saveAreaEvent(event);
  return handleAreaMoves('AB', events, deps);
}

describe('handleAreaMoves', () => {
  test('publishes each move the fix completes as an area.moved event', async () => {
    await ingest(fix(100, ['entered', 'home']));
    await ingest(fix(200, ['exited', 'home']));
    const moves = await ingest(fix(300, ['entered', 'work']));

    expect(moves).toEqual([
      {
        fromAreaId: 'home',
        toAreaId: 'work',
        fromAreaIds: ['home'],
        toAreaIds: ['work'],
        leftAt: 200,
        arrivedAt: 300,
      },
    ]);
    expect(deps.eventPublisher.publish).toHaveBeenCalledTimes(1);
    // The event names the places, not every area of their stays.
    expect(deps.eventPublisher.publish).toHaveBeenCalledWith({
      _type: 'area.moved',
      userId: 'AB',
      fromAreaId: 'home',
      toAreaId: 'work',
      leftAt: 200,
      arrivedAt: 300,
    });
  });

  test('notifies once when a rule is completed, naming the areas', async () => {
    await routeRules.addRule(
      buildRouteRule({ name: 'Morning', steps: ['home', 'gym', 'work'], maxStops: 1 }),
    );

    await ingest(fix(100, ['entered', 'home']));
    await ingest(fix(200, ['exited', 'home']));
    await ingest(fix(300, ['entered', 'gym']));
    await ingest(fix(400, ['exited', 'gym']));
    await ingest(fix(500, ['entered', 'cafe']));
    expect(deps.notificationSender.sendNotification).not.toHaveBeenCalled();
    // Handed over: work is entered on the same fix that confirms leaving the cafe.
    await ingest(fix(600, ['exited', 'cafe'], ['entered', 'work']));

    expect(deps.notificationSender.sendNotification).toHaveBeenCalledTimes(1);
    expect(deps.notificationSender.sendNotification).toHaveBeenCalledWith(
      'AB went Home → Gym → Work',
      'Route rule "Morning": AB went Home → Gym → Work with 1 stop on the way, arriving at 1970-01-01T00:10:00.000Z.',
    );
    expect(await routeRules.listLatestFirings('AB')).toEqual([
      { ruleId: 'rule-1', userId: 'AB', arrivedAt: 600, firedAt: 1_000_000 },
    ]);
  });

  test('publishes a round trip once it lasted over five minutes or went far', async () => {
    await ingest(fix(100, ['entered', 'home']));

    // Out for four minutes, never more than 60 m past the edge: drift, or a step outside.
    await ingest(fix(200, ['exited', 'home']));
    saveFixNorthOfHome(160, 300);
    expect(await ingest(fix(440, ['entered', 'home']))).toEqual([]);

    // Out for four minutes again, but 400 m past the edge on the way.
    await ingest(fix(1_000, ['exited', 'home']));
    saveFixNorthOfHome(500, 1_120);
    const drive = await ingest(fix(1_240, ['entered', 'home']));

    // Out for six minutes, with no fixes on the way at all.
    await ingest(fix(2_000, ['exited', 'home']));
    const walk = await ingest(fix(2_360, ['entered', 'home']));

    expect([...drive, ...walk].map(({ leftAt, arrivedAt }) => [leftAt, arrivedAt])).toEqual([
      [1_000, 1_240],
      [2_000, 2_360],
    ]);
    expect(deps.eventPublisher.publish).toHaveBeenCalledTimes(2);
    expect(deps.eventPublisher.publish).toHaveBeenCalledWith({
      _type: 'area.moved',
      userId: 'AB',
      fromAreaId: 'home',
      toAreaId: 'home',
      leftAt: 2_000,
      arrivedAt: 2_360,
    });
  });

  test('a round trip completes no rule and adds no stop to one', async () => {
    await routeRules.addRule(buildRouteRule({ id: 'rule-1', steps: ['work', 'home'] }));
    await routeRules.addRule(
      buildRouteRule({ id: 'rule-2', name: 'Gym', steps: ['work', 'gym'], maxStops: 1 }),
    );
    await ingest(fix(100, ['entered', 'work']));
    await ingest(fix(200, ['exited', 'work']));
    await ingest(fix(300, ['entered', 'home']));
    expect(deps.notificationSender.sendNotification).toHaveBeenCalledTimes(1);

    // A walk around the block: back at Home, but not arriving there from Work again.
    await ingest(fix(400, ['exited', 'home']));
    expect(await ingest(fix(1_400, ['entered', 'home']))).toHaveLength(1);
    expect(deps.notificationSender.sendNotification).toHaveBeenCalledTimes(1);

    // Work → Gym with one stop allowed: Home was one stop, however often the user left it.
    await ingest(fix(2_000, ['exited', 'home']));
    await ingest(fix(2_600, ['entered', 'gym']));
    expect(deps.notificationSender.sendNotification).toHaveBeenCalledTimes(2);
    expect(deps.notificationSender.sendNotification).toHaveBeenLastCalledWith(
      'AB went Work → Gym',
      'Route rule "Gym": AB went Work → Gym with 1 stop on the way, arriving at 1970-01-01T00:43:20.000Z.',
    );
  });

  test('names a move after the smallest area left, and a rule from the area around it still fires', async () => {
    await routeRules.addRule(
      buildRouteRule({ id: 'rule-1', name: 'Out', steps: ['neighbourhood', 'work'] }),
    );
    await ingest(fix(100, ['entered', 'neighbourhood']));
    await ingest(fix(150, ['entered', 'home']));
    await ingest(fix(200, ['exited', 'home']));
    await ingest(fix(250, ['exited', 'neighbourhood']));
    const moves = await ingest(fix(900, ['entered', 'work']));

    expect(moves.map((move) => `${move.fromAreaId}→${move.toAreaId}`)).toEqual(['home→work']);
    expect(deps.notificationSender.sendNotification).toHaveBeenCalledWith(
      'AB went Neighbourhood → Work',
      'Route rule "Out": AB went Neighbourhood → Work with no stops, arriving at 1970-01-01T00:15:00.000Z.',
    );
  });

  test('the same fix handled twice notifies once', async () => {
    await routeRules.addRule(buildRouteRule({ steps: ['home', 'work'] }));
    await ingest(fix(100, ['entered', 'home']));
    await ingest(fix(200, ['exited', 'home']));
    const arrival = fix(300, ['entered', 'work']);

    // Handled again before its events were stored the second time, and after.
    await handleAreaMoves('AB', arrival, deps);
    await handleAreaMoves('AB', arrival, deps);

    expect(deps.notificationSender.sendNotification).toHaveBeenCalledTimes(1);
  });

  test('the same fix handled twice pushes to ntfy once', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
    try {
      const ntfyDeps: HandleAreaMovesDeps = {
        ...deps,
        notificationSender: new NtfyNotificationSender(
          { url: 'https://ntfy.example', topic: 'alerts' },
          deps.logger,
        ),
      };
      await routeRules.addRule(buildRouteRule({ steps: ['home', 'work'] }));
      await ingest(fix(100, ['entered', 'home']));
      await ingest(fix(200, ['exited', 'home']));
      const arrival = fix(300, ['entered', 'work']);
      for (const event of arrival) locations.saveAreaEvent(event);

      await handleAreaMoves('AB', arrival, ntfyDeps);
      await handleAreaMoves('AB', arrival, ntfyDeps);

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const body = JSON.parse(String(fetchSpy.mock.calls[0]![1]?.body));
      expect(body.title).toBe('AB went Home → Work');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test('a sender that throws for one rule still lets the next rule notify', async () => {
    await routeRules.addRule(
      buildRouteRule({ id: 'short', name: 'Short', steps: ['gym', 'work'] }),
    );
    await routeRules.addRule(
      buildRouteRule({ id: 'long', name: 'Long', steps: ['home', 'gym', 'work'] }),
    );
    deps.notificationSender.sendNotification.mockImplementationOnce(() =>
      Promise.reject(new Error('ntfy is down')),
    );

    await ingest(fix(100, ['entered', 'home']));
    await ingest(fix(200, ['exited', 'home']));
    await ingest(fix(300, ['entered', 'gym']));
    await ingest(fix(400, ['exited', 'gym']));
    await ingest(fix(500, ['entered', 'work']));

    expect(deps.notificationSender.sendNotification).toHaveBeenCalledTimes(2);
    expect(deps.logger.error).toHaveBeenCalledTimes(1);
    // Both firings are recorded, so the failed one is not sent again later.
    expect(await routeRules.listLatestFirings('AB')).toHaveLength(2);
  });

  test('does not fire for a nested container, a disabled rule or a deleted area', async () => {
    await routeRules.addRule(buildRouteRule({ id: 'nested', steps: ['home', 'gym'] }));
    await routeRules.addRule(
      // gym → work does happen below, but the rule is off.
      buildRouteRule({ id: 'off', steps: ['gym', 'work'], isEnabled: false }),
    );
    await routeRules.addRule(buildRouteRule({ id: 'gone', steps: ['deleted', 'work'] }));

    // Gym surrounds home: leaving home is being back in the gym, not a move.
    await ingest(fix(100, ['entered', 'gym']));
    await ingest(fix(200, ['entered', 'home']));
    await ingest(fix(300, ['exited', 'home']));
    await ingest(fix(400, ['exited', 'gym']));
    await ingest(fix(500, ['entered', 'work']));
    await ingest(fix(600, ['exited', 'work']));
    await ingest(fix(700, ['entered', 'deleted']));
    await ingest(fix(800, ['exited', 'deleted']));
    await ingest(fix(900, ['entered', 'work']));

    expect(deps.notificationSender.sendNotification).not.toHaveBeenCalled();
  });

  test('a fix that completes no move reads no rules', async () => {
    const listRules = spyOn(routeRules, 'listRules');

    expect(await handleAreaMoves('AB', [], deps)).toEqual([]);
    expect(await ingest(fix(100, ['entered', 'home']))).toEqual([]);
    expect(listRules).not.toHaveBeenCalled();
    expect(deps.eventPublisher.publish).not.toHaveBeenCalled();
  });

  test('finds the same moves live, fix by fix, as the move graph finds in the stored events', async () => {
    const fixes = [
      fix(100, ['entered', 'home']),
      fix(200, ['exited', 'home']),
      fix(300, ['entered', 'gym']),
      fix(400, ['entered', 'cafe']),
      fix(450, ['exited', 'gym']),
      fix(500, ['exited', 'cafe'], ['entered', 'work']),
      fix(600, ['exited', 'work']),
      fix(700, ['entered', 'work']),
      fix(800, ['exited', 'work']),
      fix(900, ['entered', 'home']),
    ];
    const live: AreaMove[] = [];
    for (const events of fixes) live.push(...(await ingest(events)));

    const graph = await buildAreaMoveGraph(await locations.listAreaEvents('AB'), AREAS, {
      recentMoveLimit: 100,
    });
    expect(live).toEqual(graph.recentMoves);
    expect(live.map((move) => `${move.fromAreaId}→${move.toAreaId}`)).toEqual([
      'home→gym',
      'gym→cafe',
      'cafe→work',
      'work→home',
    ]);
  });
});

test('loops use reliable distance or strictly over five minutes and never trigger route rules', async () => {
  deps.locations = locations;
  const home = AREAS[0]!;
  await ingest(fix(1, ['entered', 'home']));
  await ingest(fix(10, ['exited', 'home']));
  locations.saveLocation({
    _type: 'location',
    tid: 'AB',
    tst: 20,
    lat: home.lat + 0.01,
    lon: home.lon,
    acc: 500,
  });
  expect(await ingest(fix(310, ['entered', 'home']))).toEqual([]);
  await ingest(fix(400, ['exited', 'home']));
  locations.saveLocation({
    _type: 'location',
    tid: 'AB',
    tst: 420,
    lat: home.lat + 0.01,
    lon: home.lon,
    acc: 10,
  });
  expect(await ingest(fix(430, ['entered', 'home']))).toHaveLength(1);
  await ingest(fix(500, ['exited', 'home']));
  expect(await ingest(fix(801, ['entered', 'home']))).toHaveLength(1);
  expect(deps.notificationSender.sendNotification).not.toHaveBeenCalled();
});

test('confirming a round trip by distance leaves the next one able to read its fixes', async () => {
  deps.locations = locations;
  const home = AREAS[0]!;
  const saveFarFix = (tst: number) =>
    locations.saveLocation({
      _type: 'location',
      tid: 'AB',
      tst,
      lat: home.lat + 0.01,
      lon: home.lon,
      acc: 10,
    });
  await ingest(fix(1, ['entered', 'home']));
  for (const leftAt of [100, 1_000]) {
    await ingest(fix(leftAt, ['exited', 'home']));
    // Two far fixes: the check stops reading at the first, part-way through.
    saveFarFix(leftAt + 20);
    saveFarFix(leftAt + 40);
    expect(await ingest(fix(leftAt + 60, ['entered', 'home']))).toHaveLength(1);
  }
});

test('a same-place return adds no stop to a route in progress', async () => {
  await routeRules.addRule(buildRouteRule({ steps: ['home', 'gym', 'work'], maxStops: 0 }));
  await ingest(fix(1, ['entered', 'home']));
  await ingest(fix(2, ['exited', 'home']));
  await ingest(fix(3, ['entered', 'gym']));
  await ingest(fix(4, ['exited', 'gym']));
  await ingest(fix(305, ['entered', 'gym']));
  expect(deps.notificationSender.sendNotification).not.toHaveBeenCalled();
  await ingest(fix(306, ['exited', 'gym']));
  await ingest(fix(307, ['entered', 'work']));
  expect(deps.notificationSender.sendNotification).toHaveBeenCalledTimes(1);
});
