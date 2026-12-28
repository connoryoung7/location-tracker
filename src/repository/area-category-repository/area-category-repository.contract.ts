import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { RepositoryBackend, RepositoryBackendOpener } from '@/test/repository-backends.ts';
import { buildArea, buildAreaCategory } from '@/test/factories.ts';

/** What every `AreaCategoryRepository` must do, whichever store it writes to. */
export function describeAreaCategoryRepositoryContract(
  name: string,
  open: RepositoryBackendOpener,
): void {
  describe(`${name} AreaCategoryRepository contract`, () => {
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

    test("lists only the user's own categories, by name regardless of case", async () => {
      await backend.categories.addCategory(buildAreaCategory({ id: 'c1', name: 'work' }));
      await backend.categories.addCategory(buildAreaCategory({ id: 'c2', name: 'Gym' }));
      await backend.categories.addCategory(
        buildAreaCategory({ id: 'c3', userId: 'CD', name: 'Home' }),
      );

      expect((await backend.categories.listCategories('AB')).map(({ name }) => name)).toEqual([
        'Gym',
        'work',
      ]);
      expect(await backend.categories.listCategories('CD')).toEqual([
        buildAreaCategory({ id: 'c3', userId: 'CD', name: 'Home' }),
      ]);
    });

    test('a user cannot have two categories with the same name, ignoring case', async () => {
      expect(
        await backend.categories.addCategory(buildAreaCategory({ id: 'c1', name: 'Gym' })),
      ).toBe('added');
      expect(
        await backend.categories.addCategory(buildAreaCategory({ id: 'c2', name: 'GYM' })),
      ).toBe('name-taken');
      // Another user can.
      expect(
        await backend.categories.addCategory(
          buildAreaCategory({ id: 'c3', userId: 'CD', name: 'gym' }),
        ),
      ).toBe('added');
      expect((await backend.categories.listCategories('AB')).map(({ id }) => id)).toEqual(['c1']);
    });

    test('finds a category by name regardless of case, for its own user only', async () => {
      await backend.categories.addCategory(buildAreaCategory({ id: 'c1', name: 'Gym' }));

      expect((await backend.categories.findCategoryByName('AB', 'gYM'))?.id).toBe('c1');
      expect(await backend.categories.findCategoryByName('CD', 'Gym')).toBeUndefined();
    });

    test('renames and recolours, keeping what is not changed', async () => {
      await backend.categories.addCategory(
        buildAreaCategory({ id: 'c1', name: 'Gym', color: 'blue' }),
      );

      expect(await backend.categories.updateCategory('AB', 'c1', { name: 'Climbing' })).toBe(
        'updated',
      );
      expect(await backend.categories.getCategory('AB', 'c1')).toMatchObject({
        name: 'Climbing',
        color: 'blue',
      });

      expect(await backend.categories.updateCategory('AB', 'c1', { color: 'aqua' })).toBe(
        'updated',
      );
      expect(await backend.categories.getCategory('AB', 'c1')).toMatchObject({
        name: 'Climbing',
        color: 'aqua',
      });
    });

    test("a rename can change a category's own case but not take another's name", async () => {
      await backend.categories.addCategory(buildAreaCategory({ id: 'c1', name: 'gym' }));
      await backend.categories.addCategory(buildAreaCategory({ id: 'c2', name: 'Work' }));

      expect(await backend.categories.updateCategory('AB', 'c1', { name: 'Gym' })).toBe('updated');
      expect(await backend.categories.updateCategory('AB', 'c1', { name: 'WORK' })).toBe(
        'name-taken',
      );
      expect((await backend.categories.getCategory('AB', 'c1'))!.name).toBe('Gym');
    });

    test("another user's category can't be changed or deleted", async () => {
      await backend.categories.addCategory(buildAreaCategory({ id: 'c1', name: 'Gym' }));

      expect(await backend.categories.updateCategory('CD', 'c1', { name: 'Mine' })).toBe(
        'not-found',
      );
      expect(await backend.categories.removeCategory('CD', 'c1')).toBe(false);
      expect((await backend.categories.getCategory('AB', 'c1'))!.name).toBe('Gym');
    });

    test("deleting a category leaves its areas in place, uncategorised, and others' alone", async () => {
      await backend.categories.addCategory(buildAreaCategory({ id: 'gym', name: 'Gym' }));
      await backend.categories.addCategory(buildAreaCategory({ id: 'work', name: 'Work' }));
      await backend.areas.addArea(buildArea({ id: 'a1', categoryId: 'gym' }));
      await backend.areas.addArea(buildArea({ id: 'a2', categoryId: 'gym' }));
      await backend.areas.addArea(buildArea({ id: 'a3', categoryId: 'work' }));

      expect(await backend.categories.removeCategory('AB', 'gym')).toBe(true);

      const areas = await backend.areas.listAreas('AB');
      const byId = Object.fromEntries(areas.map((area) => [area.id, area]));
      expect(Object.keys(byId).sort()).toEqual(['a1', 'a2', 'a3']);
      expect(byId.a1).not.toHaveProperty('categoryId');
      expect(byId.a2).not.toHaveProperty('categoryId');
      expect(byId.a3!.categoryId).toBe('work');
      expect(await backend.categories.getCategory('AB', 'gym')).toBeUndefined();
      expect(await backend.categories.removeCategory('AB', 'gym')).toBe(false);
    });
  });
}
