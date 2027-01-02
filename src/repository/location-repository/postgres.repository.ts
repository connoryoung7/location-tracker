import type { ObservationCoverage } from '@/domain/types.ts';
import type { SQL, TransactionSQL } from 'bun';
import { AsyncLocalStorage } from 'node:async_hooks';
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

export class PostgresLocationRepository
  implements LocationRepository, TrackedUserRepository, AreaEventRepository
{
  private pool: SQL;
  private transaction = new AsyncLocalStorage<TransactionSQL>();

  private get conn(): SQL {
    return this.transaction.getStore() ?? this.pool;
  }

  readonly replayState = {
    readReplayState: async (userId: string): Promise<GeofenceReplayState | undefined> => {
      const [row] = await this
        .conn`SELECT state FROM geofence_replay_state WHERE user_id = ${userId}`;
      return row?.state;
    },
    clearReplayState: async (userId: string): Promise<void> => {
      await this.conn`DELETE FROM geofence_replay_state WHERE user_id = ${userId}`;
    },
  };

  async withUserLock<T>(userId: string, work: () => Promise<T>): Promise<T> {
    return this.pool.begin(async (tx) => {
      // The lock and all repository operations use this transaction's connection.
      // Postgres releases it on commit, rollback, or connection loss.
      await tx`SET LOCAL lock_timeout = '250ms'`;
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`geofence:${userId}`}, 0))`;
      return this.transaction.run(tx, work);
    });
  }

  constructor(conn: SQL) {
    this.pool = conn;
  }

  async saveLocation(payload: LocationPayload): Promise<boolean> {
    const rows = await this.conn`
      INSERT INTO locations (lat, lon, tst, tid, acc, alt, batt, vel, conn, tag, topic)
      VALUES (
        ${payload.lat},
        ${payload.lon},
        ${payload.tst},
        ${payload.tid},
        ${payload.acc ?? null},
        ${payload.alt ?? null},
        ${payload.batt ?? null},
        ${payload.vel ?? null},
        ${payload.conn ?? null},
        ${payload.tag ?? null},
        ${payload.topic ?? null}
      ) ON CONFLICT DO NOTHING RETURNING id
    `;
    return rows.length > 0;
  }

  async saveTransition(payload: TransitionPayload): Promise<void> {
    await this.conn`
      INSERT INTO transitions (tst, wtst, acc, event, lat, lon, tid, "desc", t, rid)
      VALUES (
        ${payload.tst},
        ${payload.wtst},
        ${payload.acc},
        ${payload.event},
        ${payload.lat ?? null},
        ${payload.lon ?? null},
        ${payload.tid ?? null},
        ${payload.desc ?? null},
        ${payload.t ?? null},
        ${payload.rid ?? null}
      )
    `;
  }

  async saveWaypoint(payload: WaypointPayload): Promise<void> {
    await this.conn`
      INSERT INTO waypoints ("desc", tst, lat, lon, rad, uuid, major, minor, rid)
      VALUES (
        ${payload.desc},
        ${payload.tst},
        ${payload.lat ?? null},
        ${payload.lon ?? null},
        ${payload.rad ?? null},
        ${payload.uuid ?? null},
        ${payload.major ?? null},
        ${payload.minor ?? null},
        ${payload.rid ?? null}
      )
    `;
  }

  async saveAddress(lat: number, lon: number, address: Address): Promise<void> {
    await this.conn`
      INSERT INTO addresses (lat, lon, display_name, street, city, state, country, country_code, postal_code)
      VALUES (
        ${lat},
        ${lon},
        ${address.displayName},
        ${address.street ?? null},
        ${address.city ?? null},
        ${address.state ?? null},
        ${address.country ?? null},
        ${address.countryCode ?? null},
        ${address.postalCode ?? null}
      )
    `;
  }

  async migrate(): Promise<void> {
    await this.conn`CREATE TABLE IF NOT EXISTS geofence_replay_state (
      user_id TEXT PRIMARY KEY,
      state JSONB NOT NULL
    )`;
    await this.conn`
      CREATE TABLE IF NOT EXISTS locations (
        id SERIAL PRIMARY KEY,
        lat DOUBLE PRECISION NOT NULL,
        lon DOUBLE PRECISION NOT NULL,
        tst INTEGER NOT NULL,
        tid TEXT NOT NULL,
        acc DOUBLE PRECISION,
        alt DOUBLE PRECISION,
        batt INTEGER,
        vel DOUBLE PRECISION,
        conn TEXT,
        tag TEXT,
        topic TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `;
    // Every read is one user's fixes over a time frame, in time order.
    await this.conn`CREATE INDEX IF NOT EXISTS locations_tid_tst_idx ON locations (tid, tst)`;
    await this.conn`
      CREATE TABLE IF NOT EXISTS waypoints (
        id SERIAL PRIMARY KEY,
        "desc" TEXT NOT NULL,
        tst INTEGER NOT NULL,
        lat DOUBLE PRECISION,
        lon DOUBLE PRECISION,
        rad DOUBLE PRECISION,
        uuid TEXT,
        major INTEGER,
        minor INTEGER,
        rid TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `;
    await this.conn`
      CREATE TABLE IF NOT EXISTS addresses (
        id SERIAL PRIMARY KEY,
        lat DOUBLE PRECISION NOT NULL,
        lon DOUBLE PRECISION NOT NULL,
        display_name TEXT NOT NULL,
        street TEXT,
        city TEXT,
        state TEXT,
        country TEXT,
        country_code TEXT,
        postal_code TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `;
    await this.conn`
      CREATE TABLE IF NOT EXISTS transitions (
        id SERIAL PRIMARY KEY,
        tst INTEGER NOT NULL,
        wtst INTEGER NOT NULL,
        acc DOUBLE PRECISION NOT NULL,
        event TEXT NOT NULL,
        lat DOUBLE PRECISION,
        lon DOUBLE PRECISION,
        tid TEXT,
        "desc" TEXT,
        t TEXT,
        rid TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `;
    await this.conn`
      CREATE TABLE IF NOT EXISTS areas (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        lat DOUBLE PRECISION NOT NULL,
        lon DOUBLE PRECISION NOT NULL,
        radius DOUBLE PRECISION NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `;
    await this.conn`CREATE INDEX IF NOT EXISTS areas_user_id_idx ON areas (user_id)`;
    // Categories group a user's areas. Created before areas.category_id, which
    // references it; names are unique per user regardless of case.
    await this.conn`
      CREATE TABLE IF NOT EXISTS area_categories (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        color TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `;
    await this
      .conn`CREATE INDEX IF NOT EXISTS area_categories_user_id_idx ON area_categories (user_id)`;
    await this.conn`
      CREATE UNIQUE INDEX IF NOT EXISTS area_categories_user_id_name_idx
      ON area_categories (user_id, lower(name))
    `;
    await this.conn`
      ALTER TABLE areas ADD COLUMN IF NOT EXISTS category_id TEXT
      REFERENCES area_categories (id) ON DELETE SET NULL
    `;
    await this.conn`CREATE INDEX IF NOT EXISTS areas_category_id_idx ON areas (category_id)`;
    await this.conn`
      CREATE TABLE IF NOT EXISTS area_events (
        id SERIAL PRIMARY KEY,
        type TEXT NOT NULL,
        user_id TEXT NOT NULL,
        area_id TEXT NOT NULL,
        area_name TEXT,
        lat DOUBLE PRECISION NOT NULL,
        lon DOUBLE PRECISION NOT NULL,
        tst INTEGER NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `;
    await this
      .conn`CREATE INDEX IF NOT EXISTS area_events_user_id_tst_idx ON area_events (user_id, tst)`;
    // Route rules notify when a user goes through their areas in order. `steps`
    // is a JSON array of area IDs; a firing is keyed by the arrival that
    // completed the rule, so the same fix can only notify once.
    await this.conn`
      CREATE TABLE IF NOT EXISTS route_rules (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        steps TEXT NOT NULL,
        max_stops INTEGER NOT NULL DEFAULT 0,
        within_seconds INTEGER,
        is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `;
    await this.conn`CREATE INDEX IF NOT EXISTS route_rules_user_id_idx ON route_rules (user_id)`;
    await this.conn`
      CREATE TABLE IF NOT EXISTS route_rule_firings (
        rule_id TEXT NOT NULL REFERENCES route_rules (id) ON DELETE CASCADE,
        user_id TEXT NOT NULL,
        arrived_at INTEGER NOT NULL,
        fired_at INTEGER NOT NULL,
        PRIMARY KEY (rule_id, arrived_at)
      )
    `;
    await this.conn`
      CREATE INDEX IF NOT EXISTS route_rule_firings_user_id_idx ON route_rule_firings (user_id)
    `;
    await this.pool.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(67194712)`;
      if (!(await tx`SELECT to_regclass('locations_identity') AS existing`)[0].existing) {
        await tx`LOCK TABLE locations IN SHARE ROW EXCLUSIVE MODE`;
        await tx`DELETE FROM locations WHERE id NOT IN (SELECT MIN(id) FROM locations GROUP BY tid, tst, lat, lon)`;
        await tx`CREATE UNIQUE INDEX IF NOT EXISTS locations_identity ON locations (tid, tst, lat, lon)`;
      }
      if (!(await tx`SELECT to_regclass('area_events_identity') AS existing`)[0].existing) {
        await tx`LOCK TABLE area_events IN SHARE ROW EXCLUSIVE MODE`;
        await tx`DELETE FROM area_events WHERE id NOT IN (SELECT MIN(id) FROM area_events GROUP BY user_id, area_id, type, tst)`;
        await tx`CREATE UNIQUE INDEX IF NOT EXISTS area_events_identity ON area_events (user_id, area_id, type, tst)`;
      }
    });
  }

  async saveAreaEvent(event: GeofenceEvent): Promise<void> {
    await this.conn`
      INSERT INTO area_events (type, user_id, area_id, area_name, lat, lon, tst)
      VALUES (
        ${event._type},
        ${event.userId},
        ${event.areaId},
        ${event.areaName ?? null},
        ${event.lat},
        ${event.lon},
        ${event.tst}
      ) ON CONFLICT DO NOTHING
    `;
  }

  async *listLocations(
    userId: string,
    range: { from?: number; to?: number } = {},
  ): AsyncIterable<LocationPayload> {
    let timestamp = range.from ?? 0;
    let id = 0;
    while (true) {
      // The index range starts where the last batch ended, not at `from`, so a
      // long read doesn't scan everything before each batch again.
      const rows = await this.conn`SELECT id, lat, lon, tst, tid, acc FROM locations
        WHERE tid = ${userId} AND tst >= ${timestamp} AND tst <= ${range.to ?? 2147483647}
        AND (tst > ${timestamp} OR (tst = ${timestamp} AND id > ${id})) ORDER BY tst, id LIMIT 1000`;
      if (!rows.length) return;
      for (const row of rows) {
        timestamp = row.tst;
        id = row.id;
        yield {
          _type: 'location',
          lat: row.lat,
          lon: row.lon,
          tst: row.tst,
          tid: row.tid,
          ...(row.acc === null ? {} : { acc: row.acc }),
        };
      }
    }
  }

  async replaceAreaEvents(
    userId: string,
    events: GeofenceEvent[],
    state?: GeofenceReplayState,
  ): Promise<number> {
    const replace = async (tx: SQL) => {
      const [before] =
        await tx`SELECT COUNT(*) AS count FROM area_events WHERE user_id = ${userId}`;
      await tx`DELETE FROM area_events WHERE user_id = ${userId}`;
      for (const event of events) {
        if (event.userId !== userId) throw new Error('Event user mismatch');
      }
      for (let offset = 0; offset < events.length; offset += 1000) {
        const rows = events.slice(offset, offset + 1000).map((event) => ({
          type: event._type,
          user_id: userId,
          area_id: event.areaId,
          area_name: event.areaName ?? null,
          lat: event.lat,
          lon: event.lon,
          tst: event.tst,
        }));
        await tx`INSERT INTO area_events ${tx(rows)} ON CONFLICT DO NOTHING`;
      }
      if (state) {
        await tx`INSERT INTO geofence_replay_state (user_id, state) VALUES (${userId}, ${state}::jsonb)
          ON CONFLICT (user_id) DO UPDATE SET state = EXCLUDED.state`;
      }
      return Number(before.count);
    };
    const transaction = this.transaction.getStore();
    return transaction ? transaction.savepoint(replace) : this.pool.begin(replace);
  }

  async listAreaEvents(
    userId: string,
    { limit = DEFAULT_AREA_EVENT_LIMIT, before }: { limit?: number; before?: number } = {},
  ): Promise<GeofenceEvent[]> {
    // Two queries rather than a sentinel: `tst` is an INTEGER, so a bound past
    // its range would be rejected rather than compared.
    const rows: AreaEventRow[] =
      before === undefined
        ? await this.conn`
            SELECT type, user_id, area_id, area_name, lat, lon, tst FROM area_events
            WHERE user_id = ${userId} ORDER BY tst DESC, id DESC LIMIT ${limit}`
        : await this.conn`
            SELECT type, user_id, area_id, area_name, lat, lon, tst FROM area_events
            WHERE user_id = ${userId} AND tst < ${before}
            ORDER BY tst DESC, id DESC LIMIT ${limit}`;
    return rows.map(toGeofenceEvent);
  }

  async observationCoverage(userId: string, from: number, to: number) {
    const [row] = await this
      .conn`SELECT MIN(tst) AS earliest, MAX(tst) AS latest, MIN(CASE WHEN tst >= ${from} AND tst < ${to} THEN tst END) AS first, MAX(CASE WHEN tst >= ${from} AND tst < ${to} THEN tst END) AS last FROM locations WHERE tid = ${userId}`;
    return row as ObservationCoverage;
  }
  async *streamAreaEvents(userId: string, from = 0, to = 2147483648) {
    let tst = from,
      id = 0;
    while (true) {
      const rows = await this
        .conn`SELECT * FROM area_events WHERE user_id=${userId} AND (tst,id)>(${tst},${id}) AND tst < ${to}::bigint ORDER BY tst,id LIMIT 512`;
      if (!rows.length) return;
      for (const row of rows) {
        tst = row.tst;
        id = row.id;
        yield { ...toGeofenceEvent(row), id };
      }
    }
  }
  async listUserIds(): Promise<string[]> {
    const rows = await this
      .conn`SELECT tid AS user_id FROM locations UNION SELECT user_id FROM areas ORDER BY user_id`;
    return rows.map((row: { user_id: string }) => row.user_id);
  }

  async healthCheck(): Promise<void> {
    await this.conn`SELECT 1`;
  }

  async close(): Promise<void> {
    await this.conn.close();
  }
}
