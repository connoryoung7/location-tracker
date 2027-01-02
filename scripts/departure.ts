import { Database } from 'bun:sqlite';
import { SQL } from 'bun';
import { parseArgs } from 'node:util';
import { observedRouteTrips } from '@/application/observed-route-trips.ts';
import {
  recommendDeparture,
  evaluateDepartures,
  WEEKDAYS,
  type Weekday,
} from '@/application/recommend-departure.ts';
import { isDateKey, zonedDayRange } from '@/application/zoned-day.ts';
import { SqliteLocationRepository } from '@/repository/location-repository/sqlite.repository.ts';
import { PostgresLocationRepository } from '@/repository/location-repository/postgres.repository.ts';
import { PostgresAreaRepository } from '@/repository/area-repository/postgres.repository.ts';
import { SqliteAreaRepository } from '@/repository/area-repository/sqlite.repository.ts';

const usage = `bun scripts/departure.ts recommend --user ID --from AREA_ID --to AREA_ID --tz ZONE --weekday Mon --arrive 09:00
bun scripts/departure.ts evaluate --user ID --from AREA_ID --to AREA_ID --tz ZONE --holdout YYYY-MM-DD
Choose --db PATH (defaults to DB_PATH or location-tracker.db) or --postgres-url URL.`;

async function main() {
  const { values, positionals } = parseArgs({
    args: Bun.argv.slice(2),
    allowPositionals: true,
    options: {
      user: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      tz: { type: 'string' },
      weekday: { type: 'string' },
      arrive: { type: 'string' },
      holdout: { type: 'string' },
      db: { type: 'string' },
      'postgres-url': { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const [command] = positionals;
  const { user, from, to, tz, weekday, arrive, holdout } = values;
  if (
    positionals.length !== 1 ||
    !user ||
    !from ||
    !to ||
    !tz ||
    (values.db && values['postgres-url'])
  )
    throw Error(usage);
  new Intl.DateTimeFormat('en', { timeZone: tz });
  let query: (trips: Awaited<ReturnType<typeof observedRouteTrips>>) => unknown;
  if (command === 'evaluate' && holdout && isDateKey(holdout) && !weekday && !arrive) {
    const cutoff = zonedDayRange(holdout, tz).from;
    query = (trips) => evaluateDepartures(trips, tz, cutoff);
  } else if (
    command === 'recommend' &&
    WEEKDAYS.includes(weekday as Weekday) &&
    arrive &&
    /^([01]\d|2[0-3]):[0-5]\d$/.test(arrive) &&
    !holdout
  ) {
    const minute = Number(arrive.slice(0, 2)) * 60 + Number(arrive.slice(3));
    query = (trips) => recommendDeparture(trips, tz, weekday as Weekday, minute);
  } else throw Error(usage);
  const sql = values['postgres-url'] ? new SQL(values['postgres-url']) : undefined;
  const db = sql
    ? undefined
    : new Database(values.db ?? process.env.DB_PATH ?? 'location-tracker.db', { readonly: true });
  try {
    const repo = sql
      ? new PostgresLocationRepository(sql)
      : new SqliteLocationRepository(db!, { readOnly: true });
    // To name each stay after its smallest area, and to check round trips.
    const areas = await (
      sql ? new PostgresAreaRepository(sql) : new SqliteAreaRepository(db!)
    ).listAreas(user);
    console.log(
      JSON.stringify(
        query(await observedRouteTrips(repo, user, { fromAreaId: from, toAreaId: to }, areas)),
        null,
        2,
      ),
    );
  } finally {
    db?.close();
    await sql?.close();
  }
}
if (import.meta.main)
  main().catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
