import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_TIME_FRAME,
  describeTimeFrame,
  isRangeOpen,
  parseTimeFrame,
  resolveTimeFrame,
  timeFrameParams,
} from '@/application/time-frame.ts';
import { zonedDayRange } from '@/application/zoned-day.ts';

/** 2026-11-22 15:30 in New York (20:30 UTC). */
const NOW = Date.UTC(2026, 10, 22, 20, 30);
const NY = 'America/New_York';

describe('parseTimeFrame', () => {
  test('defaults to the last 7 days', () => {
    expect(parseTimeFrame({})).toEqual({ ok: true, frame: DEFAULT_TIME_FRAME });
    expect(parseTimeFrame({ range: '' })).toEqual({ ok: true, frame: DEFAULT_TIME_FRAME });
  });

  test('reads each preset', () => {
    for (const preset of ['today', 'yesterday', '7d', '30d', '90d', 'all'] as const) {
      expect(parseTimeFrame({ range: preset })).toEqual({
        ok: true,
        frame: { kind: 'preset', preset },
      });
    }
  });

  test('reads a custom range, one day included', () => {
    expect(parseTimeFrame({ range: 'custom', from: '2026-11-01', to: '2026-11-07' })).toEqual({
      ok: true,
      frame: { kind: 'custom', from: '2026-11-01', to: '2026-11-07' },
    });
    expect(parseTimeFrame({ range: 'custom', from: '2026-11-01', to: '2026-11-01' }).ok).toBe(true);
  });

  test('rejects an unknown range, bad dates, and from after to', () => {
    expect(parseTimeFrame({ range: 'toString' }).ok).toBe(false);
    expect(parseTimeFrame({ range: 'custom', from: '2026-02-30', to: '2026-03-01' }).ok).toBe(
      false,
    );
    expect(parseTimeFrame({ range: 'custom', from: '2026-11-01' }).ok).toBe(false);
    expect(parseTimeFrame({ range: 'custom', from: '2026-11-08', to: '2026-11-07' })).toEqual({
      ok: false,
      message: 'The from date must be on or before the to date.',
    });
    expect(parseTimeFrame({ range: ['7d'] }).ok).toBe(false);
  });

  test('still reads the legacy days parameter', () => {
    expect(parseTimeFrame({ days: '30' })).toEqual({
      ok: true,
      frame: { kind: 'preset', preset: '30d' },
    });
    expect(parseTimeFrame({ days: 'all' })).toEqual({
      ok: true,
      frame: { kind: 'preset', preset: 'all' },
    });
    expect(parseTimeFrame({ days: 'toString' }).ok).toBe(false);
    // `range` wins when both are sent.
    expect(parseTimeFrame({ range: 'today', days: '30' })).toEqual({
      ok: true,
      frame: { kind: 'preset', preset: 'today' },
    });
  });
});

describe('resolveTimeFrame', () => {
  test("today and yesterday are the viewer's calendar days", () => {
    expect(resolveTimeFrame({ kind: 'preset', preset: 'today' }, NY, NOW)).toEqual(
      zonedDayRange('2026-11-22', NY),
    );
    expect(resolveTimeFrame({ kind: 'preset', preset: 'yesterday' }, NY, NOW)).toEqual(
      zonedDayRange('2026-11-21', NY),
    );
  });

  test('a late evening in New York is still that day there, though UTC is on the next', () => {
    const lateEvening = Date.UTC(2026, 10, 23, 3, 0); // 22:00 on the 22nd in New York
    expect(resolveTimeFrame({ kind: 'preset', preset: 'today' }, NY, lateEvening)).toEqual(
      zonedDayRange('2026-11-22', NY),
    );
  });

  test('last N days runs from midnight N - 1 days ago to the end of today', () => {
    expect(resolveTimeFrame({ kind: 'preset', preset: '7d' }, NY, NOW)).toEqual({
      from: zonedDayRange('2026-11-16', NY).from,
      to: zonedDayRange('2026-11-22', NY).to,
    });
    expect(resolveTimeFrame({ kind: 'preset', preset: '30d' }, 'UTC', NOW).from).toBe(
      Date.UTC(2026, 9, 24) / 1000,
    );
  });

  test('a range across a daylight-saving change keeps the zone’s own midnights', () => {
    // New York falls back on 2026-11-01, so that day is 25 hours long.
    const range = resolveTimeFrame(
      { kind: 'custom', from: '2026-11-01', to: '2026-11-01' },
      NY,
      NOW,
    );
    expect(range.to! - range.from!).toBe(25 * 3600);
    expect(range.from).toBe(Date.UTC(2026, 10, 1, 4) / 1000);
  });

  test('a custom range includes both ends', () => {
    expect(
      resolveTimeFrame({ kind: 'custom', from: '2026-11-01', to: '2026-11-07' }, 'UTC', NOW),
    ).toEqual({ from: Date.UTC(2026, 10, 1) / 1000, to: Date.UTC(2026, 10, 8) / 1000 });
  });

  test('all time has no ends', () => {
    expect(resolveTimeFrame({ kind: 'preset', preset: 'all' }, NY, NOW)).toEqual({});
  });
});

test('isRangeOpen says whether a range reaches now', () => {
  expect(isRangeOpen({}, NOW)).toBe(true);
  expect(isRangeOpen(resolveTimeFrame({ kind: 'preset', preset: 'today' }, NY, NOW), NOW)).toBe(
    true,
  );
  expect(isRangeOpen(resolveTimeFrame({ kind: 'preset', preset: 'yesterday' }, NY, NOW), NOW)).toBe(
    false,
  );
});

test('describeTimeFrame and timeFrameParams', () => {
  expect(describeTimeFrame({ kind: 'preset', preset: '7d' })).toBe('Last 7 days');
  expect(describeTimeFrame({ kind: 'custom', from: '2026-11-01', to: '2026-11-07' })).toBe(
    'Nov 1, 2026 – Nov 7, 2026',
  );
  expect(describeTimeFrame({ kind: 'custom', from: '2026-11-01', to: '2026-11-01' })).toBe(
    'Nov 1, 2026',
  );
  expect(timeFrameParams({ kind: 'preset', preset: 'today' })).toEqual({ range: 'today' });
  expect(timeFrameParams({ kind: 'custom', from: '2026-11-01', to: '2026-11-07' })).toEqual({
    range: 'custom',
    from: '2026-11-01',
    to: '2026-11-07',
  });
});
