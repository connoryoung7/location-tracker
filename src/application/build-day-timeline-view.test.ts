import { describe, expect, test } from 'bun:test';

import type { DayTimeline, TimelineStop, TimelineLeg } from '@/application/build-day-timeline.ts';
import { buildDayTimelineView, formatDistance } from '@/application/build-day-timeline-view.ts';
import { zonedDayRange } from '@/application/zoned-day.ts';

const DATE = '2026-11-22';
const TIME_ZONE = 'America/New_York';
const DAY = zonedDayRange(DATE, TIME_ZONE);
const HOUR = 3600;

const HOME = { lat: 42.3467, lon: -71.0972 };
const MARKET = { lat: 42.3603, lon: -71.0554 };

function stop(overrides: Partial<TimelineStop> = {}): TimelineStop {
  return {
    kind: 'stop',
    label: 'Home',
    category: 'Saved area',
    isFromOpenStreetMap: false,
    ...HOME,
    arrivedAt: DAY.from + 8 * HOUR,
    departedAt: DAY.from + 9 * HOUR,
    ...overrides,
  };
}

/** A leg from Home to the market; its one segment follows `path`, or it has none when estimated. */
function leg(overrides: Partial<TimelineLeg> = {}): TimelineLeg {
  const startedAt = DAY.from + 9 * HOUR;
  const built: Omit<TimelineLeg, 'segments'> = {
    kind: 'leg',
    startedAt,
    endedAt: startedAt + 23 * 60,
    path: [
      { ...HOME, tst: startedAt },
      { lat: 42.3525, lon: -71.0825, tst: startedAt + 600 },
      { ...MARKET, tst: startedAt + 23 * 60 },
    ],
    distanceMeters: 3_240,
    isPathEstimated: false,
    isOngoing: false,
    isFromOpenStreetMap: false,
    fromLabel: 'Home',
    toLabel: 'Fresh Market',
    ...overrides,
  };
  return { ...built, segments: overrides.segments ?? (built.isPathEstimated ? [] : [built.path]) };
}

function timeline(entries: DayTimeline['entries']): DayTimeline {
  return { userId: 'AB', date: DATE, timeZone: TIME_ZONE, day: DAY, entries };
}

describe('buildDayTimelineView', () => {
  test('lists stops and legs with times in the time zone, durations and distances', () => {
    const view = buildDayTimelineView(
      timeline([
        stop(),
        leg(),
        stop({
          label: 'Fresh Market',
          category: 'Grocery store',
          isFromOpenStreetMap: true,
          ...MARKET,
          arrivedAt: DAY.from + 9 * HOUR + 23 * 60,
          departedAt: DAY.from + 10 * HOUR + 33 * 60,
        }),
      ]),
    );

    expect(view.dayLabel).toBe('Sunday, November 22, 2026');
    expect(
      view.rows.map(({ entryId, kind, label, timeLabel, detail }) => ({
        entryId,
        kind,
        label,
        timeLabel,
        detail,
      })),
    ).toEqual([
      {
        entryId: 'entry-1',
        kind: 'stop',
        label: 'Home',
        timeLabel: '8:00 AM – 9:00 AM',
        detail: 'Saved area · 1h',
      },
      {
        entryId: 'entry-2',
        kind: 'leg',
        label: 'Home → Fresh Market',
        timeLabel: '9:00 AM – 9:23 AM',
        detail: '23 min · 3.2 km',
      },
      {
        entryId: 'entry-3',
        kind: 'stop',
        label: 'Fresh Market',
        timeLabel: '9:23 AM – 10:33 AM',
        detail: 'Grocery store · 1h 10m',
      },
    ]);
    expect(view.usesOpenStreetMap).toBe(true);
  });

  test('clips stops at either end of the day, saying they carry on', () => {
    const view = buildDayTimelineView(
      timeline([
        stop({ arrivedAt: DAY.from - 6 * HOUR, departedAt: DAY.from + 7 * HOUR + 42 * 60 }),
        stop({ arrivedAt: DAY.from + 22 * HOUR, departedAt: DAY.to + 8 * HOUR }),
      ]),
    );

    expect(view.rows[0]).toMatchObject({
      timeLabel: 'Until 7:42 AM',
      detail: 'Saved area · 7h 42m',
      startsAt: DAY.from,
    });
    expect(view.rows[1]).toMatchObject({ timeLabel: 'From 10:00 PM', endsAt: DAY.to });
    expect(
      buildDayTimelineView(
        timeline([stop({ arrivedAt: DAY.from - HOUR, departedAt: DAY.to + HOUR })]),
      ).rows[0]!.timeLabel,
    ).toBe('All day');
  });

  test('labels legs that start or end mid-journey, and estimated or ongoing ones', () => {
    const view = buildDayTimelineView(
      timeline([
        leg({ fromLabel: undefined, isPathEstimated: true, distanceMeters: null }),
        leg({ toLabel: undefined, isOngoing: true }),
        leg({ fromLabel: undefined, toLabel: undefined }),
      ]),
    );

    expect(view.rows.map((row) => [row.label, row.detail])).toEqual([
      ['To Fresh Market', '23 min · distance unknown'],
      ['From Home', '23 min · 3.2 km · no stop yet'],
      ['On the move', '23 min · 3.2 km'],
    ]);
    expect(view.rows[0]!.isPathEstimated).toBe(true);
  });

  test('draws stops as points and legs as lines, framed together', () => {
    const view = buildDayTimelineView(timeline([stop(), leg()]));

    expect(view.featureCollection.features).toEqual([
      {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [HOME.lon, HOME.lat] },
        properties: { entryId: 'entry-1', kind: 'stop', isPathEstimated: false },
      },
      {
        type: 'Feature',
        geometry: {
          type: 'LineString',
          coordinates: [
            [HOME.lon, HOME.lat],
            [-71.0825, 42.3525],
            [MARKET.lon, MARKET.lat],
          ],
        },
        properties: { entryId: 'entry-2', kind: 'leg', isPathEstimated: false },
      },
    ]);
    expect(view.bounds).toEqual([HOME.lon, HOME.lat, MARKET.lon, MARKET.lat]);
    expect(view.rows[1]!.bounds).toEqual([HOME.lon, HOME.lat, MARKET.lon, MARKET.lat]);
  });

  test('draws each segment simplified, keeping its ends and either side of an area edge; plays back every fix', () => {
    const startedAt = DAY.from + 9 * HOUR;
    // Due east along a street, a fix every 10 s, each a metre or so off the line.
    const street = Array.from({ length: 31 }, (_, index) => ({
      lat: HOME.lat + (index % 2 ? 0.00001 : 0),
      lon: HOME.lon + index * 0.001,
      tst: startedAt + index * 10,
    }));
    const [first, second] = [street.slice(0, 20), street.slice(20)];
    // A small area around one fix on the street: in after the 6th fix, out after the 7th.
    const area = { lat: HOME.lat, lon: HOME.lon + 0.0068, radius: 40 };
    const entry = leg({ path: street, segments: [first!, second!] });

    const plain = buildDayTimelineView(timeline([entry]));
    const withArea = buildDayTimelineView(timeline([entry]), { areas: [area] });

    const drawn = (view: ReturnType<typeof buildDayTimelineView>) =>
      view.featureCollection.features.map((feature) =>
        (feature.geometry.coordinates as [number, number][]).map(([lon]) =>
          Math.round((lon - HOME.lon) * 1000),
        ),
      );
    expect(drawn(plain)).toEqual([
      [0, 19],
      [20, 30],
    ]);
    expect(drawn(withArea)).toEqual([
      [0, 6, 7, 8, 19],
      [20, 30],
    ]);
    // Playback follows every fix, as time along the route matters there.
    expect(plain.track).toHaveLength(31);
  });

  test('plays back from the day only: a stop holds still, a leg follows its route', () => {
    const view = buildDayTimelineView(
      timeline([stop({ arrivedAt: DAY.from - 6 * HOUR, departedAt: DAY.from + 9 * HOUR }), leg()]),
    );

    expect(view.track).toEqual([
      [HOME.lon, HOME.lat, DAY.from],
      [HOME.lon, HOME.lat, DAY.from + 9 * HOUR],
      [HOME.lon, HOME.lat, DAY.from + 9 * HOUR],
      [-71.0825, 42.3525, DAY.from + 9 * HOUR + 600],
      [MARKET.lon, MARKET.lat, DAY.from + 9 * HOUR + 23 * 60],
    ]);
  });

  test('a route crossing midnight gives playback a position from the very start and end', () => {
    const crossing = (from: number, to: number) =>
      leg({
        startedAt: from,
        endedAt: to,
        path: [
          { ...HOME, tst: from },
          { ...MARKET, tst: to },
        ],
      });
    const view = buildDayTimelineView(
      timeline([crossing(DAY.from - 600, DAY.from + 600), crossing(DAY.to - 600, DAY.to + 600)]),
    );

    const midway = [(HOME.lon + MARKET.lon) / 2, (HOME.lat + MARKET.lat) / 2];
    expect(view.track[0]![2]).toBe(DAY.from);
    expect(view.track[0]![0]).toBeCloseTo(midway[0]!, 6);
    expect(view.track[0]![1]).toBeCloseTo(midway[1]!, 6);
    expect(view.track.at(-1)![2]).toBe(DAY.to);
    expect(view.track.every(([, , tst]) => tst >= DAY.from && tst <= DAY.to)).toBe(true);
  });

  test('a route crossing midnight over the 180° meridian is placed on it, not across the world', () => {
    const view = buildDayTimelineView(
      timeline([
        leg({
          startedAt: DAY.from - 600,
          endedAt: DAY.from + 600,
          path: [
            { lat: -17, lon: 179, tst: DAY.from - 600 },
            { lat: -17, lon: -179, tst: DAY.from + 600 },
          ],
        }),
      ]),
    );

    expect(view.track[0]![2]).toBe(DAY.from);
    expect(Math.abs(view.track[0]![0])).toBeCloseTo(180, 6);
  });

  test('credits OpenStreetMap for a leg naming a looked-up stop outside the day', () => {
    const view = buildDayTimelineView(
      timeline([
        leg({ isFromOpenStreetMap: true, startedAt: DAY.from - 600 }),
        stop({ ...MARKET, label: 'Home' }),
      ]),
    );

    expect(view.usesOpenStreetMap).toBe(true);
  });

  test('an empty day has no rows, features or bounds', () => {
    const view = buildDayTimelineView(timeline([]));

    expect(view.rows).toEqual([]);
    expect(view.featureCollection.features).toEqual([]);
    expect(view.bounds).toBeUndefined();
    expect(view.usesOpenStreetMap).toBe(false);
  });
});

describe('formatDistance', () => {
  test.each([
    [12.4, '12 m'],
    [650, '650 m'],
    [3_240, '3.2 km'],
    [14_600, '15 km'],
  ])('%d m is %s', (meters, label) => {
    expect(formatDistance(meters)).toBe(label);
  });
});
