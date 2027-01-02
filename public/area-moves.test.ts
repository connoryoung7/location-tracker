import { describe, expect, mock, test } from 'bun:test';
import { Window } from 'happy-dom';

import {
  ARROW_IMAGE_ID,
  arrowImage,
  attachAreaMoves,
  MOVES_ARROW_LAYER_ID,
  MOVES_HIT_LAYER_ID,
  MOVES_LINE_LAYER_ID,
  TRIP_ROUTE_LAYER_ID,
} from '@/../public/area-moves.js';

type Handler = (event?: unknown) => void;

const ROW = {
  edgeId: 'move-0',
  fromLabel: 'Home',
  toLabel: 'Work',
  count: 4,
  travelLabel: 'usually 25 min',
  lastArrivedLabel: 'Tue, Nov 14, 5:13 PM',
  bounds: [-71.06, 42.36, -71.03, 42.36],
};

const VIEW = {
  userId: 'AB',
  rows: [ROW],
  featureCollection: {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: {
          type: 'LineString',
          coordinates: [
            [-71.06, 42.36],
            [-71.03, 42.36],
          ],
        },
        properties: { edgeId: 'move-0', weight: 1 } as Record<string, unknown>,
      },
      {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [-71.045, 42.357] },
        properties: { edgeId: 'move-0', bearing: 90, weight: 1 } as Record<string, unknown>,
      },
    ],
  },
};

type FeatureCollection = typeof VIEW.featureCollection;

function fakeMap({ layers = ['events-points'] } = {}) {
  const handlers: Record<string, Handler[]> = {};
  const sources: Record<string, { setData: ReturnType<typeof mock> }> = {};
  const sourceFor = (id: string) =>
    (sources[id] ??= { setData: mock((_data: FeatureCollection) => {}) });
  /** The arrows' source. */
  const source = sourceFor('area-moves');
  const images = new Set<string>();
  const existing = new Set(layers);
  return {
    source,
    /** The picked trip's route. */
    routeSource: sourceFor('area-trip-route'),
    images,
    on(event: string, layerOrHandler: string | Handler, handler?: Handler) {
      const key = handler ? `${event}:${String(layerOrHandler)}` : event;
      (handlers[key] ??= []).push((handler ?? layerOrHandler) as Handler);
    },
    fire(key: string, event?: unknown) {
      for (const handler of handlers[key] ?? []) handler(event);
    },
    addSource: mock(() => {}),
    addLayer: mock((layer: { id: string }, _before?: string) => {
      existing.add(layer.id);
    }),
    getLayer: (id: string) => (existing.has(id) ? { id } : undefined),
    setPaintProperty: mock((_layer: string, _property: string, _value: unknown) => {}),
    hasImage: (id: string) => images.has(id),
    addImage: mock((id: string, _image: unknown, _options: unknown) => {
      images.add(id);
    }),
    getSource: (id: string) => sourceFor(id),
    fitBounds: mock((_bounds: unknown, _options: unknown) => {}),
    getCanvas: () => ({ style: { cursor: '' } }),
  };
}

function setup({ isDrawing = false, layers = ['events-points'] } = {}) {
  const window = new Window();
  const document = window.document;
  document.body.innerHTML = '<div id="moves"></div>';
  const map = fakeMap({ layers });
  const opened: { lngLat: unknown; text: string | null }[] = [];
  class MockPopup {
    lngLat: unknown;
    setLngLat(lngLat: unknown) {
      this.lngLat = lngLat;
      return this;
    }
    setDOMContent(content: { textContent: string | null }) {
      opened.push({ lngLat: this.lngLat, text: content.textContent });
      return this;
    }
  }
  const colorScheme = new EventTarget();
  const moves = attachAreaMoves(map, {
    Popup: MockPopup,
    showPopup: () => {},
    isDrawing: () => isDrawing,
    isCurrentUser: (userId: string) => userId === 'AB',
    beforeLayerId: 'events-points',
    colorScheme,
    root: document,
  });
  const list = document.getElementById('moves')!;

  /** What htmx does when a moves fragment arrives. */
  const swap = (html: string) => {
    list.innerHTML = html;
    list.dispatchEvent(new window.CustomEvent('htmx:afterSwap', { bubbles: true }));
  };
  const fragment = (view: unknown) =>
    `<ol><li><button class="move-locate" data-edge-id="move-0" data-bounds='${JSON.stringify(ROW.bounds)}'>Home → Work</button></li></ol>
     <script type="application/json" id="moves-data">${JSON.stringify(view)}</script>`;
  const rendered = () => map.source.setData.mock.calls.at(-1)![0].features;

  return { document, map, list, swap, fragment, rendered, opened, colorScheme, moves };
}

describe('arrowImage', () => {
  const alphaAt = (image: ReturnType<typeof arrowImage>, x: number, y: number) =>
    image.data[(y * image.width + x) * 4 + 3]!;

  test('is a white signed distance field, opaque inside and clear outside', () => {
    const image = arrowImage(32);

    expect(image.data).toHaveLength(32 * 32 * 4);
    expect(alphaAt(image, 16, 20)).toBe(255);
    expect(alphaAt(image, 0, 0)).toBe(0);
    expect(image.data[0]).toBe(255);
  });

  test('points up: narrow at the top and wide at the bottom', () => {
    const image = arrowImage(32);
    const widthOfRow = (y: number) =>
      Array.from({ length: 32 }, (_, x) => alphaAt(image, x, y)).filter((alpha) => alpha >= 192)
        .length;

    expect(widthOfRow(8)).toBeLessThan(widthOfRow(24));
  });
});

describe('attachAreaMoves', () => {
  test('draws its layers under the event points, with the arrow image', () => {
    const { map } = setup();
    map.fire('load');

    expect(map.addLayer.mock.calls.map(([layer, before]) => [layer.id, before])).toEqual([
      [MOVES_LINE_LAYER_ID, 'events-points'],
      [MOVES_HIT_LAYER_ID, 'events-points'],
      [MOVES_ARROW_LAYER_ID, 'events-points'],
      [TRIP_ROUTE_LAYER_ID, 'events-points'],
    ]);
    expect(map.addImage.mock.calls[0]![0]).toBe(ARROW_IMAGE_ID);
    expect(map.addImage.mock.calls[0]![2]).toEqual({ sdf: true });
  });

  test('draws on top when the layer to go under is missing', () => {
    const { map } = setup({ layers: [] });
    map.fire('load');

    expect(map.addLayer.mock.calls.map(([, before]) => before)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  test('re-adds the arrow image when a rebuilt style has lost it', () => {
    const { map } = setup();
    map.fire('load');
    map.images.clear();
    map.fire('styleimagemissing', { id: ARROW_IMAGE_ID });
    map.fire('styleimagemissing', { id: 'something-else' });

    expect(map.addImage).toHaveBeenCalledTimes(2);
  });

  test('draws a swapped-in view, tagging each feature with its user', () => {
    const { map, swap, fragment, rendered } = setup();
    map.fire('load');
    swap(fragment(VIEW));

    expect(rendered()).toHaveLength(2);
    expect(rendered()[0]!.properties).toMatchObject({ edgeId: 'move-0', userId: 'AB' });
  });

  test('holds a view that arrives before the map loads', () => {
    const { map, swap, fragment, rendered } = setup();
    swap(fragment(VIEW));
    expect(map.source.setData).not.toHaveBeenCalled();

    map.fire('load');
    expect(rendered()).toHaveLength(2);
  });

  test('keeps the last arrows when an error arrives without data', () => {
    const { map, swap, fragment } = setup();
    map.fire('load');
    swap(fragment(VIEW));
    swap('<p class="notice">Could not load moves. Retrying…</p>');

    expect(map.source.setData).toHaveBeenCalledTimes(2);
  });

  test("clicking a move's line or arrow names it, how often and how long", () => {
    const { map, swap, fragment, rendered, opened } = setup();
    map.fire('load');
    swap(fragment(VIEW));

    for (const layer of [MOVES_HIT_LAYER_ID, MOVES_ARROW_LAYER_ID]) {
      map.fire(`click:${layer}`, { features: [rendered()[0]], lngLat: [-71.05, 42.36] });
    }

    expect(opened).toHaveLength(2);
    expect(opened[0]!.text).toBe('Home → Work4 moves · usually 25 min · last Tue, Nov 14, 5:13 PM');
  });

  test("ignores clicks while drawing, and on another user's arrows", () => {
    const drawing = setup({ isDrawing: true });
    drawing.map.fire('load');
    drawing.swap(drawing.fragment(VIEW));
    drawing.map.fire(`click:${MOVES_HIT_LAYER_ID}`, { features: [drawing.rendered()[0]] });
    expect(drawing.opened).toEqual([]);

    const switched = setup();
    switched.map.fire('load');
    switched.swap(switched.fragment({ ...VIEW, userId: 'CD' }));
    switched.map.fire(`click:${MOVES_HIT_LAYER_ID}`, { features: [switched.rendered()[0]] });
    expect(switched.opened).toEqual([]);
  });

  test("a list row frames the move and opens its popup on the move's arrow", () => {
    const { map, swap, fragment, list, opened } = setup();
    map.fire('load');
    swap(fragment(VIEW));
    (list.querySelector('.move-locate') as unknown as { click(): void }).click();

    expect(map.fitBounds.mock.calls[0]![0]).toEqual(ROW.bounds);
    expect(opened[0]!.lngLat).toEqual([-71.045, 42.357]);
  });

  test("a trip row highlights its move's arrow the same way", () => {
    const { map, swap, list, opened } = setup();
    map.fire('load');
    swap(
      `<ol class="trip-list"><li><button class="trip-locate" data-edge-id="move-0">Home → Work</button></li></ol>
       <script type="application/json" id="moves-data">${JSON.stringify(VIEW)}</script>`,
    );
    (list.querySelector('.trip-locate') as unknown as { click(): void }).click();

    expect(map.fitBounds.mock.calls[0]![0]).toEqual(ROW.bounds);
    expect(opened[0]!.text).toContain('Home → Work');
    expect(opened[0]!.lngLat).toEqual([-71.045, 42.357]);
  });

  test('a trip row with a seen route draws it over the arrows and frames it, until another is picked', () => {
    const { map, swap, list, opened } = setup();
    map.fire('load');
    const segments = [
      [
        [-71.06, 42.36],
        [-71.05, 42.37],
      ],
      [
        [-71.04, 42.365],
        [-71.03, 42.36],
      ],
    ];
    const view = {
      ...VIEW,
      trips: [
        { edgeId: 'move-0', segments },
        { edgeId: 'move-0', segments: [] },
      ],
    };
    const html = `<ol class="trip-list">
         <li><button class="trip-locate" data-edge-id="move-0" data-trip-index="0">Seen</button></li>
         <li><button class="trip-locate" data-edge-id="move-0" data-trip-index="1">Unseen</button></li>
       </ol>
       <script type="application/json" id="moves-data">${JSON.stringify(view)}</script>`;
    const click = (index: number) =>
      (list.querySelectorAll('.trip-locate')[index] as unknown as { click(): void }).click();
    const route = () =>
      map.routeSource.setData.mock.calls.at(-1)![0] as {
        features: { geometry: { coordinates: unknown } }[];
      };
    swap(html);
    const arrowsDrawn = map.source.setData.mock.calls.length;

    click(0);
    expect(route().features.map((feature) => feature.geometry.coordinates)).toEqual(segments);
    expect(map.fitBounds.mock.calls.at(-1)![0]).toEqual([-71.06, 42.36, -71.03, 42.37]);
    // The arrows stay as they were, and no popup opens.
    expect(map.source.setData).toHaveBeenCalledTimes(arrowsDrawn);
    expect(opened).toEqual([]);

    // The next poll for the same user keeps it; a trip with no route clears it.
    swap(html);
    expect(route().features).toHaveLength(2);
    click(1);
    expect(route().features).toEqual([]);
    expect(map.fitBounds.mock.calls.at(-1)![0]).toEqual(ROW.bounds);
  });

  test("another user's view clears the route", () => {
    const { map, swap, list } = setup();
    map.fire('load');
    const view = {
      ...VIEW,
      trips: [
        {
          edgeId: 'move-0',
          segments: [
            [
              [-71.06, 42.36],
              [-71.05, 42.37],
            ],
          ],
        },
      ],
    };
    swap(
      `<ol class="trip-list"><li><button class="trip-locate" data-edge-id="move-0" data-trip-index="0">Seen</button></li></ol>
       <script type="application/json" id="moves-data">${JSON.stringify(view)}</script>`,
    );
    (list.querySelector('.trip-locate') as unknown as { click(): void }).click();

    swap(
      `<script type="application/json" id="moves-data">${JSON.stringify({ ...VIEW, userId: 'CD' })}</script>`,
    );

    expect(map.routeSource.setData.mock.calls.at(-1)![0]).toEqual({
      type: 'FeatureCollection',
      features: [],
    });
  });

  test('clear drops the arrows', () => {
    const { map, swap, fragment, rendered, moves } = setup();
    map.fire('load');
    swap(fragment(VIEW));
    moves.clear();

    expect(rendered()).toEqual([]);
  });

  test('recolours the arrows and the route when the colour scheme changes', () => {
    const { map, colorScheme } = setup();
    map.fire('load');
    colorScheme.dispatchEvent(new Event('change'));

    expect(map.setPaintProperty.mock.calls.map(([layer, property]) => [layer, property])).toEqual([
      [MOVES_LINE_LAYER_ID, 'line-color'],
      [MOVES_ARROW_LAYER_ID, 'icon-color'],
      [TRIP_ROUTE_LAYER_ID, 'line-color'],
    ]);
  });
});
