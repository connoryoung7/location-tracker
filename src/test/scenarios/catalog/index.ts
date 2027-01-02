import { boundaryDrift } from '@/test/scenarios/catalog/boundary-drift.ts';
import { brokenRoutes } from '@/test/scenarios/catalog/broken-routes.ts';
import { commute } from '@/test/scenarios/catalog/commute.ts';
import { nestedAreas } from '@/test/scenarios/catalog/nested-areas.ts';
import { offlineSync } from '@/test/scenarios/catalog/offline-sync.ts';
import { referenceDay, referenceDayDelayed } from '@/test/scenarios/catalog/reference-day.ts';
import { retries } from '@/test/scenarios/catalog/retries.ts';
import { roundTrips } from '@/test/scenarios/catalog/round-trips.ts';
import { twoDevices } from '@/test/scenarios/catalog/two-devices.ts';
import type { Scenario } from '@/test/scenarios/scenario.ts';

/** Every built-in scenario, as `just simulate` lists them. */
export const SCENARIOS: Scenario[] = [
  referenceDay,
  referenceDayDelayed,
  commute,
  retries,
  offlineSync,
  boundaryDrift,
  nestedAreas,
  twoDevices,
  roundTrips,
  brokenRoutes,
];

export function findScenario(name: string): Scenario | undefined {
  return SCENARIOS.find((scenario) => scenario.name === name);
}
