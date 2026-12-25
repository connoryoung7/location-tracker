export type PubSubEvent = {
  _type: string;
};

export type AreaEnteredEvent = PubSubEvent & {
  _type: 'area.entered';
  userId: string;
  areaId: string;
  areaName?: string;
  lat: number;
  lon: number;
  tst: number;
};

export type AreaExitedEvent = PubSubEvent & {
  _type: 'area.exited';
  userId: string;
  areaId: string;
  areaName?: string;
  lat: number;
  lon: number;
  tst: number;
};

export type GeofenceEvent = AreaEnteredEvent | AreaExitedEvent;

/**
 * A user moved from one of their areas to another, worked out from their
 * enter and exit events as they arrive (see `AreaMoveTracker`).
 */
export type AreaMovedEvent = PubSubEvent & {
  _type: 'area.moved';
  userId: string;
  fromAreaId: string;
  toAreaId: string;
  /** When leaving was confirmed (Unix epoch seconds). */
  leftAt: number;
  /** When the user entered the area they moved to (Unix epoch seconds). */
  arrivedAt: number;
};

export type DomainEvent = GeofenceEvent | AreaMovedEvent;

export function isGeofenceEvent(event: DomainEvent): event is GeofenceEvent {
  return event._type === 'area.entered' || event._type === 'area.exited';
}

export class LateLocationError extends Error {}
