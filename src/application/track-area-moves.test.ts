import { describe, expect, test } from 'bun:test';
import { AreaMoveTracker } from '@/application/track-area-moves.ts';
import type { GeofenceEvent } from '@/domain/events.ts';

function entered(areaId: string, tst: number): GeofenceEvent {
  return { _type: 'area.entered', userId: 'AB', areaId, lat: 0, lon: 0, tst };
}

function exited(areaId: string, tst: number): GeofenceEvent {
  return { _type: 'area.exited', userId: 'AB', areaId, lat: 0, lon: 0, tst };
}

/** Feeds each event as its own fix and returns every move made. */
function replay(tracker: AreaMoveTracker, events: GeofenceEvent[]) {
  return events.flatMap((event) => tracker.applyFix([event]));
}

describe('AreaMoveTracker', () => {
  test('leaving one area and entering another is a move between them', () => {
    const tracker = new AreaMoveTracker();
    const moves = replay(tracker, [
      entered('home', 100),
      exited('home', 200),
      entered('work', 900),
    ]);

    expect(moves).toEqual([{ fromAreaId: 'home', toAreaId: 'work', leftAt: 200, arrivedAt: 900 }]);
  });

  test('chains moves through several areas', () => {
    const tracker = new AreaMoveTracker();
    const moves = replay(tracker, [
      entered('home', 100),
      exited('home', 200),
      entered('gym', 300),
      exited('gym', 400),
      entered('work', 500),
    ]);

    expect(moves.map((move) => `${move.fromAreaId}>${move.toAreaId}`)).toEqual([
      'home>gym',
      'gym>work',
    ]);
  });

  test('going out and coming straight back is not a move', () => {
    const tracker = new AreaMoveTracker();
    const moves = replay(tracker, [
      entered('home', 100),
      exited('home', 200),
      entered('home', 300),
    ]);

    expect(moves).toEqual([]);
  });

  test('entering the next area before the last exit is confirmed still counts, arriving first', () => {
    // Exits wait out the cushion, so between nearby areas the enter comes first.
    const tracker = new AreaMoveTracker();
    const moves = replay(tracker, [
      entered('home', 100),
      entered('shop', 150),
      exited('home', 170),
    ]);

    expect(moves).toEqual([{ fromAreaId: 'home', toAreaId: 'shop', leftAt: 150, arrivedAt: 150 }]);
  });

  test('leaving an area nested in another is not a move to the outer one', () => {
    const tracker = new AreaMoveTracker();
    const moves = replay(tracker, [
      entered('neighbourhood', 100),
      entered('home', 200),
      exited('home', 300),
    ]);

    expect(moves).toEqual([]);
    expect(tracker.position).toEqual({ kind: 'at', areaId: 'neighbourhood', since: 100 });
  });

  test('leaving nested areas in one fix is a single departure from the most recently entered one', () => {
    const tracker = new AreaMoveTracker();
    tracker.applyFix([entered('neighbourhood', 100)]);
    tracker.applyFix([entered('home', 200)]);
    // Stored newest first, outer before inner: the order must not matter.
    expect(tracker.applyFix([exited('neighbourhood', 400), exited('home', 400)])).toEqual([]);
    expect(tracker.applyFix([entered('work', 900)])).toEqual([
      { fromAreaId: 'home', toAreaId: 'work', leftAt: 400, arrivedAt: 900 },
    ]);
  });

  test('an exit and an enter in the same fix are a move, whichever was stored first', () => {
    for (const fix of [
      [entered('work', 500), exited('home', 500)],
      [exited('home', 500), entered('work', 500)],
    ]) {
      const tracker = new AreaMoveTracker();
      tracker.applyFix([entered('home', 100)]);
      expect(tracker.applyFix(fix)).toEqual([
        { fromAreaId: 'home', toAreaId: 'work', leftAt: 500, arrivedAt: 500 },
      ]);
    }
  });

  test('areas entered together are not moves between each other', () => {
    const tracker = new AreaMoveTracker();
    tracker.applyFix([entered('a', 100), entered('b', 100)]);

    expect(tracker.applyFix([exited('a', 200)])).toEqual([]);
  });

  test('history that starts part-way through a stay still finds the move out of it', () => {
    const tracker = new AreaMoveTracker();
    const moves = replay(tracker, [exited('home', 200), entered('work', 900)]);

    expect(moves).toEqual([{ fromAreaId: 'home', toAreaId: 'work', leftAt: 200, arrivedAt: 900 }]);
  });

  test('a repeated enter keeps the first arrival', () => {
    const tracker = new AreaMoveTracker();
    replay(tracker, [entered('home', 100), entered('home', 300)]);

    expect(tracker.position).toEqual({ kind: 'at', areaId: 'home', since: 100 });
  });

  describe('position', () => {
    test('is unknown before any event', () => {
      expect(new AreaMoveTracker().position).toEqual({ kind: 'unknown' });
    });

    test('is the area most recently entered while inside several', () => {
      const tracker = new AreaMoveTracker();
      replay(tracker, [entered('home', 100), entered('garden', 200)]);

      expect(tracker.position).toEqual({ kind: 'at', areaId: 'garden', since: 200 });
    });

    test('is travelling from the last area left while outside them all', () => {
      const tracker = new AreaMoveTracker();
      replay(tracker, [entered('home', 100), exited('home', 200)]);

      expect(tracker.position).toEqual({ kind: 'travelling', fromAreaId: 'home', since: 200 });
    });
  });
});

test('simultaneous endpoint ties use stable IDs in either storage order', () => {
  for (const order of [
    ['b', 'a'],
    ['a', 'b'],
  ]) {
    const tracker = new AreaMoveTracker();
    tracker.applyFix(order.map((id) => entered(id, 1)));
    tracker.applyFix(order.map((id) => exited(id, 2)));
    expect(tracker.applyFix([entered('z', 3), entered('y', 3)])).toEqual([
      { fromAreaId: 'a', toAreaId: 'y', leftAt: 2, arrivedAt: 3 },
    ]);
  }
});
