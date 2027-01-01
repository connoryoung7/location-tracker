import type { ObservationCoverage } from '@/domain/types.ts';
import type { Database } from 'bun:sqlite';
import type {
  Address,
  GeofenceReplayState,
  LocationPayload,
  TransitionPayload,
  WaypointPayload,
} from '@/domain/types.ts';
import type { GeofenceEvent } from '@/domain/events.ts';
import type {
  AreaEventRepository,
  LocationRepository,
  TrackedUserRepository,
} from '@/domain/ports.ts';
import {
  DEFAULT_AREA_EVENT_LIMIT,
  toGeofenceEvent,
  type AreaEventRow,
} from '@/repository/location-repository/area-event-row.ts';

export class SqliteLocationRepository
  implements LocationRepository, TrackedUserRepository, AreaEventRepository
{
  private db: Database;

  private queue: Promise<unknown> = Promise.resolve();
  readonly replayState = {
    readReplayState: async (userId: string): Promise<GeofenceReplayState | undefined> => {
      const row = this.db
        .query('SELECT state FROM geofence_replay_state WHERE user_id = ?')
        .get(userId) as { state: string } | null;
      return row ? JSON.parse(row.state) : undefined;
    },
    clearReplayState: async (userId: string): Promise<void> => {
      this.db.run('DELETE FROM geofence_replay_state WHERE user_id = ?', [userId]);
    },
  };

  // SQLite serializes writers database-wide. BEGIN IMMEDIATE also coordinates
  // separate app/ingestion processes; process death rolls back and releases it.
  async withUserLock<T>(_userId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.queue;
    let release!: () => void;
    this.queue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      this.db.run('BEGIN IMMEDIATE');
      try {
        const result = await work();
        this.db.run('COMMIT');
        return result;
      } catch (error) {
        this.db.run('ROLLBACK');
        throw error;
      }
    } finally {
      release();
    }
  }

  constructor(db: Database, { readOnly = false } = {}) {
    this.db = db;
    db.run('PRAGMA busy_timeout = 1000');
    if (!readOnly)
      db.run(
        'CREATE TABLE IF NOT EXISTS geofence_replay_state (user_id TEXT PRIMARY KEY, state TEXT NOT NULL)',
      );
  }

  saveLocation(payload: LocationPayload): boolean | Promise<boolean> {
    // Another live request must not join an in-flight replay transaction.
    if (this.db.inTransaction) return this.queue.then(() => this.saveLocation(payload));
    return (
      this.db
        .query(
          `INSERT INTO locations (lat, lon, tst, tid, acc, alt, batt, vel, conn, tag, topic)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
        )
        .run(
          payload.lat,
          payload.lon,
          payload.tst,
          payload.tid,
          payload.acc ?? null,
          payload.alt ?? null,
          payload.batt ?? null,
          payload.vel ?? null,
          payload.conn ?? null,
          payload.tag ?? null,
          payload.topic ?? null,
        ).changes > 0
    );
  }

  saveTransition(payload: TransitionPayload): void {
    this.db.run(
      `INSERT INTO transitions (tst, wtst, acc, event, lat, lon, tid, "desc", t, rid)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        payload.tst,
        payload.wtst,
        payload.acc,
        payload.event,
        payload.lat ?? null,
        payload.lon ?? null,
        payload.tid ?? null,
        payload.desc ?? null,
        payload.t ?? null,
        payload.rid ?? null,
      ],
    );
  }

  saveWaypoint(payload: WaypointPayload): void {
    this.db.run(
      `INSERT INTO waypoints ("desc", tst, lat, lon, rad, uuid, major, minor, rid)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        payload.desc,
        payload.tst,
        payload.lat ?? null,
        payload.lon ?? null,
        payload.rad ?? null,
        payload.uuid ?? null,
        payload.major ?? null,
        payload.minor ?? null,
        payload.rid ?? null,
      ],
    );
  }

  saveAddress(lat: number, lon: number, address: Address): void {
    this.db.run(
      `INSERT INTO addresses (lat, lon, display_name, street, city, state, country, country_code, postal_code)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        lat,
        lon,
        address.displayName,
        address.street ?? null,
        address.city ?? null,
        address.state ?? null,
        address.country ?? null,
        address.countryCode ?? null,
        address.postalCode ?? null,
      ],
    );
  }

  saveAreaEvent(event: GeofenceEvent): void {
    this.db.run(
      `INSERT OR IGNORE INTO area_events (type, user_id, area_id, area_name, lat, lon, tst)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        event._type,
        event.userId,
        event.areaId,
        event.areaName ?? null,
        event.lat,
        event.lon,
        event.tst,
      ],
    );
  }

  async *listLocations(
    userId: string,
    range: { from?: number; to?: number } = {},
  ): AsyncIterable<LocationPayload> {
    // Prepared for this read alone and finalized after it: a cached statement
    // left part-way through, by a reader that stops early, breaks the next read.
    const statement = this.db.prepare(
      `SELECT lat, lon, tst, tid, acc FROM locations WHERE tid = ? AND tst >= ? AND tst <= ? ORDER BY tst, id`,
    );
    try {
      for (const row of statement.iterate(
        userId,
        range.from ?? 0,
        range.to ?? Number.MAX_SAFE_INTEGER,
      )) {
        const { acc, ...location } = row as Omit<LocationPayload, '_type' | 'acc'> & {
          acc: number | null;
        };
        yield { _type: 'location', ...location, ...(acc === null ? {} : { acc }) };
      }
    } finally {
      statement.finalize();
    }
  }

  async replaceAreaEvents(
    userId: string,
    events: GeofenceEvent[],
    state?: GeofenceReplayState,
  ): Promise<number> {
    return this.db.transaction(() => {
      const before = this.db
        .query('SELECT COUNT(*) AS count FROM area_events WHERE user_id = ?')
        .get(userId) as { count: number };
      this.db.run('DELETE FROM area_events WHERE user_id = ?', [userId]);
      for (const event of events) {
        if (event.userId !== userId) throw new Error('Event user mismatch');
        this.saveAreaEvent(event);
      }
      if (state)
        this.db.run(
          `INSERT INTO geofence_replay_state (user_id, state) VALUES (?, ?)
        ON CONFLICT (user_id) DO UPDATE SET state = excluded.state`,
          [userId, JSON.stringify(state)],
        );
      return before.count;
    })();
  }

  async listAreaEvents(
    userId: string,
    {
      limit = DEFAULT_AREA_EVENT_LIMIT,
      before = Number.MAX_SAFE_INTEGER,
    }: { limit?: number; before?: number } = {},
  ): Promise<GeofenceEvent[]> {
    const rows = this.db
      .query(
        `SELECT type, user_id, area_id, area_name, lat, lon, tst FROM area_events
         WHERE user_id = ? AND tst < ? ORDER BY tst DESC, id DESC LIMIT ?`,
      )
      .all(userId, before, limit) as AreaEventRow[];
    return rows.map(toGeofenceEvent);
  }

  async observationCoverage(userId: string, from: number, to: number) {
    return this.db
      .query(
        `SELECT MIN(tst) AS earliest, MAX(tst) AS latest, MIN(CASE WHEN tst >= ? AND tst < ? THEN tst END) AS first, MAX(CASE WHEN tst >= ? AND tst < ? THEN tst END) AS last FROM locations WHERE tid = ?`,
      )
      .get(from, to, from, to, userId) as ObservationCoverage;
  }
  async *streamAreaEvents(userId: string, from = 0, to = 2147483648) {
    const statement = this.db.prepare(
      'SELECT * FROM area_events WHERE user_id=? AND tst>=? AND tst<? ORDER BY tst,id',
    );
    try {
      for (const row of statement.iterate(userId, from, to) as Iterable<
        AreaEventRow & { id: number }
      >) {
        yield { ...toGeofenceEvent(row), id: row.id };
      }
    } finally {
      statement.finalize();
    }
  }
  async listUserIds(): Promise<string[]> {
    const rows = this.db
      .query(
        'SELECT tid AS user_id FROM locations UNION SELECT user_id FROM areas ORDER BY user_id',
      )
      .all() as { user_id: string }[];
    return rows.map((row) => row.user_id);
  }

  async healthCheck(): Promise<void> {
    this.db.prepare('SELECT 1').get();
  }
}
