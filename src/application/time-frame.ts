import { addDays, isDateKey, zonedDateKey, zonedDayRange } from '@/application/zoned-day.ts';

/**
 * The time frame the map shows: one of a few presets, or a custom range of
 * whole days. Days are the viewer's calendar days in their own time zone, so
 * "Today" starts at their midnight, not UTC's.
 */

export const TIME_FRAME_PRESETS = ['today', 'yesterday', '7d', '30d', '90d', 'all'] as const;
export type TimeFramePreset = (typeof TIME_FRAME_PRESETS)[number];

export type TimeFrame =
  | { kind: 'preset'; preset: TimeFramePreset }
  /** `from` and `to` are `YYYY-MM-DD`, both included, `from` on or before `to`. */
  | { kind: 'custom'; from: string; to: string };

export const DEFAULT_TIME_FRAME: TimeFrame = { kind: 'preset', preset: '7d' };

export const TIME_FRAME_LABELS: Record<TimeFramePreset, string> = {
  today: 'Today',
  yesterday: 'Yesterday',
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
  all: 'All time',
};

/** The `range` value that picks a custom range, read from `from` and `to`. */
export const CUSTOM_RANGE = 'custom';

/**
 * The old `days` parameter of the moves panel, before it shared the map's time
 * frame. Kept so saved links still load.
 */
const LEGACY_DAYS: Record<string, TimeFramePreset> = {
  '7': '7d',
  '30': '30d',
  '90': '90d',
  all: 'all',
};

/** How many calendar days each "Last N days" preset covers, today included. */
const PRESET_DAYS: Partial<Record<TimeFramePreset, number>> = { '7d': 7, '30d': 30, '90d': 90 };

export type TimeFrameQuery = { range?: unknown; from?: unknown; to?: unknown; days?: unknown };

export type ParsedTimeFrame = { ok: true; frame: TimeFrame } | { ok: false; message: string };

/**
 * Reads a time frame from query parameters: `range` (a preset or `custom`), and
 * `from` and `to` for a custom range. With no `range`, the legacy `days` is
 * read, and with neither, the default.
 */
export function parseTimeFrame(query: TimeFrameQuery): ParsedTimeFrame {
  // A repeated `?range=` arrives as an array: not a time frame anyone chose.
  if (query.range !== undefined && typeof query.range !== 'string') {
    return { ok: false, message: 'Choose a time frame from the list.' };
  }
  const range = query.range ?? '';
  if (!range) {
    if (query.days === undefined) return { ok: true, frame: DEFAULT_TIME_FRAME };
    const days = typeof query.days === 'string' ? query.days : '';
    const preset = Object.hasOwn(LEGACY_DAYS, days) ? LEGACY_DAYS[days] : undefined;
    return preset
      ? { ok: true, frame: { kind: 'preset', preset } }
      : { ok: false, message: 'Choose a time frame from the list.' };
  }

  if (range === CUSTOM_RANGE) {
    const from = typeof query.from === 'string' ? query.from : '';
    const to = typeof query.to === 'string' ? query.to : '';
    if (!isDateKey(from) || !isDateKey(to)) {
      return { ok: false, message: 'Choose a from date and a to date.' };
    }
    if (from > to) {
      return { ok: false, message: 'The from date must be on or before the to date.' };
    }
    return { ok: true, frame: { kind: 'custom', from, to } };
  }

  return isPreset(range)
    ? { ok: true, frame: { kind: 'preset', preset: range } }
    : { ok: false, message: 'Choose a time frame from the list.' };
}

function isPreset(value: string): value is TimeFramePreset {
  return (TIME_FRAME_PRESETS as readonly string[]).includes(value);
}

/** Unix epoch seconds: `from` included, `to` excluded. A missing end is open. */
export type TimeRange = { from?: number; to?: number };

/**
 * When a time frame starts and ends in `timeZone`. "Last 7 days" is today and
 * the 6 calendar days before it, from that first day's midnight to the end of
 * today.
 *
 * @param timeZone A valid IANA zone (see `resolveTimeZone`).
 * @param nowMs The current time, so tests can fix it.
 */
export function resolveTimeFrame(frame: TimeFrame, timeZone: string, nowMs: number): TimeRange {
  if (frame.kind === 'custom') {
    return {
      from: zonedDayRange(frame.from, timeZone).from,
      to: zonedDayRange(frame.to, timeZone).to,
    };
  }

  const today = zonedDateKey(nowMs, timeZone);
  switch (frame.preset) {
    case 'all':
      return {};
    case 'today':
      return zonedDayRange(today, timeZone);
    case 'yesterday':
      return zonedDayRange(addDays(today, -1), timeZone);
    default: {
      const days = PRESET_DAYS[frame.preset]!;
      return {
        from: zonedDayRange(addDays(today, -(days - 1)), timeZone).from,
        to: zonedDayRange(today, timeZone).to,
      };
    }
  }
}

/** Whether a range reaches the present, so new data can still arrive in it. */
export function isRangeOpen(range: TimeRange, nowMs: number): boolean {
  return range.to === undefined || range.to * 1000 > nowMs;
}

const dateLabel = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

function formatDateKey(dateKey: string): string {
  return dateLabel.format(new Date(`${dateKey}T00:00:00Z`));
}

/** `Last 7 days`, or `Nov 1, 2026 – Nov 7, 2026` for a custom range. */
export function describeTimeFrame(frame: TimeFrame): string {
  if (frame.kind === 'preset') return TIME_FRAME_LABELS[frame.preset];
  if (frame.from === frame.to) return formatDateKey(frame.from);
  return `${formatDateKey(frame.from)} – ${formatDateKey(frame.to)}`;
}

/** The query parameters that pick this time frame, e.g. `{ range: '7d' }`. */
export function timeFrameParams(frame: TimeFrame): Record<string, string> {
  return frame.kind === 'preset'
    ? { range: frame.preset }
    : { range: CUSTOM_RANGE, from: frame.from, to: frame.to };
}
