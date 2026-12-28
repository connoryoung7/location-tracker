import { ReplayGeofence } from '@/application/replay-geofence.ts';
import { LateLocationError, type GeofenceEvent } from '@/domain/events.ts';
import type { AreaRepository, GeofenceEvaluator } from '@/domain/ports.ts';
import type { GeofenceReplayState } from '@/domain/types.ts';

type UserGeofence = {
  geofence: ReplayGeofence;
  /** The newest fix evaluated, as `geofence:last:{user}`. */
  lastEvaluatedAt?: number;
  /** A late fix was seen; until state is restored, every fix needs a replay. As `geofence:reconcile:{user}`. */
  needsReconcile: boolean;
};

/**
 * The live evaluator's rules (`geofence.lua.ts`) without Redis, so ingestion
 * can run with no services: membership from `ReplayGeofence`, which the
 * "replay matches Lua" test keeps in step, plus the script's late-fix check.
 * A fix older than the newest one evaluated throws `LateLocationError`, and
 * so does every fix after it until a replay restores state.
 *
 * Each user's areas are read once, on their first fix, so areas must be in
 * place before any fix is evaluated.
 */
export class InMemoryGeofenceEvaluator implements GeofenceEvaluator {
  private users = new Map<string, Promise<UserGeofence>>();

  constructor(
    private areaRepo: AreaRepository,
    private thresholdSeconds: number,
  ) {}

  private userGeofence(userId: string): Promise<UserGeofence> {
    let user = this.users.get(userId);
    if (!user) {
      user = this.areaRepo.listAreas(userId).then((areas) => ({
        geofence: new ReplayGeofence(areas, this.thresholdSeconds),
        needsReconcile: false,
      }));
      this.users.set(userId, user);
    }
    return user;
  }

  async restoreState(userId: string, state: GeofenceReplayState): Promise<void> {
    const user = await this.userGeofence(userId);
    user.geofence.inside.clear();
    for (const areaId of state.inside) user.geofence.inside.add(areaId);
    user.geofence.pendingExit.clear();
    for (const [areaId, since] of state.pending) user.geofence.pendingExit.set(areaId, since);
    user.needsReconcile = false;
    // As the script: a state without the field leaves the newest fix as it was.
    if (state.lastEvaluatedAt !== undefined) user.lastEvaluatedAt = state.lastEvaluatedAt;
  }

  async evaluate(userId: string, lon: number, lat: number, tst: number): Promise<GeofenceEvent[]> {
    const user = await this.userGeofence(userId);
    if (user.needsReconcile || (user.lastEvaluatedAt !== undefined && tst < user.lastEvaluatedAt)) {
      user.needsReconcile = true;
      throw new LateLocationError();
    }
    user.lastEvaluatedAt = tst;
    return user.geofence.evaluate({ _type: 'location', tid: userId, lat, lon, tst });
  }
}
