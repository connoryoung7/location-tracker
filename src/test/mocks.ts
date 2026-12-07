import { mock } from 'bun:test';
import type {
  AreaCategoryRepository,
  AreaEventRepository,
  AreaRepository,
  EventPublisher,
  Geocoder,
  GeofenceEvaluator,
  LocationRepository,
  Logger,
  MetricsCollector,
  NotificationSender,
  RouteRuleRepository,
} from '@/domain/ports.ts';
import type { GeocodingResult } from '@/domain/types.ts';

export function mockLocationRepository(): {
  [K in keyof Omit<LocationRepository, 'replayState'>]: ReturnType<typeof mock>;
} {
  return {
    saveLocation: mock(() => {}),
    saveTransition: mock(() => {}),
    saveWaypoint: mock(() => {}),
    saveAddress: mock(() => {}),
    saveAreaEvent: mock(() => {}),
    healthCheck: mock(() => Promise.resolve()),
  };
}

export function mockAreaRepository(): {
  [K in keyof AreaRepository]: ReturnType<typeof mock>;
} {
  return {
    addArea: mock(() => {}),
    // As if the area does not exist, matching getArea's default.
    updateArea: mock(() => Promise.resolve(false)),
    removeArea: mock(() => {}),
    listAreas: mock(() => Promise.resolve([])),
    listAllAreas: mock(() => Promise.resolve([])),
    getArea: mock(() => Promise.resolve(undefined)),
    setAreaCategory: mock(() => Promise.resolve(true)),
    healthCheck: mock(() => Promise.resolve()),
  };
}

export function mockAreaCategoryRepository(): {
  [K in keyof AreaCategoryRepository]: ReturnType<typeof mock>;
} {
  return {
    listCategories: mock(() => Promise.resolve([])),
    getCategory: mock(() => Promise.resolve(undefined)),
    findCategoryByName: mock(() => Promise.resolve(undefined)),
    addCategory: mock(() => Promise.resolve('added')),
    updateCategory: mock(() => Promise.resolve('updated')),
    removeCategory: mock(() => Promise.resolve(true)),
  };
}

export function mockAreaEventRepository(): {
  [K in keyof AreaEventRepository]: ReturnType<typeof mock>;
} {
  return {
    listAreaEvents: mock(() => Promise.resolve([])),
  };
}

export function mockGeofenceEvaluator(): {
  [K in keyof GeofenceEvaluator]: ReturnType<typeof mock>;
} {
  return {
    evaluate: mock(() => Promise.resolve([])),
  };
}

export function mockEventPublisher(): {
  [K in keyof EventPublisher]: ReturnType<typeof mock>;
} {
  return {
    publish: mock(() => Promise.resolve()),
  };
}

export function mockGeocoder(result?: GeocodingResult): {
  [K in keyof Geocoder]: ReturnType<typeof mock>;
} {
  return {
    reverseGeocode: mock(() => Promise.resolve(result ?? { lat: 0, lon: 0 })),
  };
}

export function mockLogger(): {
  [K in keyof Logger]: ReturnType<typeof mock>;
} {
  return {
    info: mock(() => {}),
    warn: mock(() => {}),
    error: mock(() => {}),
  };
}

export function mockNotificationSender(): {
  [K in keyof NotificationSender]: ReturnType<typeof mock>;
} {
  return {
    sendNotification: mock(() => Promise.resolve()),
  };
}

export function mockRouteRuleRepository(): {
  [K in keyof RouteRuleRepository]: ReturnType<typeof mock>;
} {
  return {
    listRules: mock(() => Promise.resolve([])),
    getRule: mock(() => Promise.resolve(undefined)),
    addRule: mock(() => Promise.resolve()),
    updateRule: mock(() => Promise.resolve(true)),
    removeRule: mock(() => Promise.resolve(true)),
    recordFiring: mock(() => Promise.resolve(true)),
    listLatestFirings: mock(() => Promise.resolve([])),
  };
}

export function mockMetricsCollector(): {
  [K in keyof MetricsCollector]: ReturnType<typeof mock>;
} {
  return {
    recordRequest: mock(() => {}),
    getMetricsText: mock(() => Promise.resolve('')),
  };
}
