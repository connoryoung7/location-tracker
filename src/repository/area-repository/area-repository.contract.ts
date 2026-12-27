import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { RepositoryBackend, RepositoryBackendOpener } from '@/test/repository-backends.ts';
import { buildArea, buildAreaCategory } from '@/test/factories.ts';

/** What every `AreaRepository` must do, whichever store it writes to. */
export function describeAreaRepositoryContract(name: string, open: RepositoryBackendOpener): void {
  describe(`${name} AreaRepository contract`, () => {
    let backend: RepositoryBackend;

    beforeAll(async () => {
      backend = await open();
    });
    beforeEach(async () => {
      await backend.reset();
    });
    afterAll(async () => {
      await backend.close();
    });

    test('persists an area and reads it back', async () => {
      const area = buildArea({ id: 'a1', userId: 'AB', name: 'Home', radius: 250 });

      await backend.areas.addArea(area);

      expect(await backend.areas.getArea('AB', 'a1')).toEqual(area);
      expect(await backend.areas.listAreas('AB')).toEqual([area]);
    });

    test('upserts by id so re-seeding converges instead of duplicating', async () => {
      await backend.areas.addArea(buildArea({ id: 'a1', name: 'Home', radius: 100 }));
      await backend.areas.addArea(buildArea({ id: 'a1', name: 'Home', radius: 999 }));

      const areas = await backend.areas.listAreas('AB');
      expect(areas).toHaveLength(1);
      expect(areas[0]!.radius).toBe(999);
    });

    test('listAllAreas spans users; listAreas and getArea are scoped to one', async () => {
      await backend.areas.addArea(buildArea({ id: 'a1', userId: 'AB' }));
      await backend.areas.addArea(buildArea({ id: 'b1', userId: 'CD' }));

      expect(await backend.areas.listAllAreas()).toHaveLength(2);
      expect(await backend.areas.listAreas('AB')).toHaveLength(1);
      expect(await backend.areas.getArea('CD', 'a1')).toBeUndefined();
    });

    test("removeArea only deletes the owner's area", async () => {
      await backend.areas.addArea(buildArea({ id: 'a1', userId: 'AB' }));

      // Wrong owner must not delete it, or one user could remove another's areas.
      await backend.areas.removeArea('CD', 'a1');
      expect(await backend.areas.getArea('AB', 'a1')).toBeDefined();

      await backend.areas.removeArea('AB', 'a1');
      expect(await backend.areas.getArea('AB', 'a1')).toBeUndefined();
    });

    test("updateArea changes an existing area's name and circle in place", async () => {
      await backend.areas.addArea(buildArea({ id: 'a1', name: 'Home', radius: 100 }));
      const edited = buildArea({ id: 'a1', name: 'Gym', lat: 42.35, lon: -71.06, radius: 80 });

      expect(await backend.areas.updateArea(edited)).toBe(true);
      expect(await backend.areas.listAllAreas()).toEqual([edited]);
    });

    test("updateArea never inserts: an unknown, deleted, or other user's area is left alone", async () => {
      await backend.areas.addArea(buildArea({ id: 'a1', name: 'Home' }));

      expect(await backend.areas.updateArea(buildArea({ id: 'nope' }))).toBe(false);
      expect(
        await backend.areas.updateArea(buildArea({ id: 'a1', userId: 'CD', name: 'Stolen' })),
      ).toBe(false);
      expect(await backend.areas.listAllAreas()).toEqual([buildArea({ id: 'a1', name: 'Home' })]);

      // A delete that wins the race must stay deleted.
      await backend.areas.removeArea('AB', 'a1');
      expect(await backend.areas.updateArea(buildArea({ id: 'a1', name: 'Back?' }))).toBe(false);
      expect(await backend.areas.listAllAreas()).toEqual([]);
    });

    describe('categories', () => {
      beforeEach(async () => {
        await backend.categories.addCategory(buildAreaCategory({ id: 'gym', name: 'Gym' }));
        await backend.categories.addCategory(
          buildAreaCategory({ id: 'work', name: 'Work', color: 'orange' }),
        );
      });

      test('an area reads back with its category, and without one when uncategorised', async () => {
        await backend.areas.addArea(buildArea({ id: 'a1', categoryId: 'gym' }));
        await backend.areas.addArea(buildArea({ id: 'a2', name: 'Park' }));

        expect((await backend.areas.getArea('AB', 'a1'))!.categoryId).toBe('gym');
        // Absent, not null, so it matches areas from the Redis projection.
        expect(await backend.areas.getArea('AB', 'a2')).not.toHaveProperty('categoryId');
      });

      test('re-upserting an area without a category keeps the one it has', async () => {
        await backend.areas.addArea(buildArea({ id: 'a1', categoryId: 'gym' }));

        // As re-running a seed or the cutover import does.
        await backend.areas.addArea(buildArea({ id: 'a1', radius: 300 }));

        expect(await backend.areas.getArea('AB', 'a1')).toMatchObject({
          radius: 300,
          categoryId: 'gym',
        });
      });

      test("editing an area's name and circle keeps its category", async () => {
        await backend.areas.addArea(buildArea({ id: 'a1', categoryId: 'gym' }));

        // The edit form sends no category, as PUT /areas/:userId/:areaId does.
        const edited = buildArea({ id: 'a1', name: 'Moved', radius: 400 });
        expect(await backend.areas.updateArea(edited)).toBe(true);

        expect((await backend.areas.getArea('AB', 'a1'))!.categoryId).toBe('gym');
      });

      test('setAreaCategory changes and clears the category, for the owner only', async () => {
        await backend.areas.addArea(buildArea({ id: 'a1' }));

        expect(await backend.areas.setAreaCategory('AB', 'a1', 'work')).toBe(true);
        expect((await backend.areas.getArea('AB', 'a1'))!.categoryId).toBe('work');

        expect(await backend.areas.setAreaCategory('CD', 'a1', 'gym')).toBe(false);
        expect((await backend.areas.getArea('AB', 'a1'))!.categoryId).toBe('work');

        expect(await backend.areas.setAreaCategory('AB', 'a1', null)).toBe(true);
        expect(await backend.areas.getArea('AB', 'a1')).not.toHaveProperty('categoryId');

        expect(await backend.areas.setAreaCategory('AB', 'missing', 'gym')).toBe(false);
      });
    });
  });
}
