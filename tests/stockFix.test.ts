import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const db = new Map<string, any>();
  const model = (name: string) => ({ name, findById: (id: string) => ({ lean: async () => db.get(`${name}/${id}`) ?? null }) });
  let n = 0;
  const tx = (fn: any) => fn({
    get: async (m: any, id: string) => structuredClone(db.get(`${m.name}/${id}`) ?? null),
    getMany: async (m: any, ids: string[]) => new Map(ids.filter((i) => db.has(`${m.name}/${i}`)).map((i) => [i, structuredClone({ ...db.get(`${m.name}/${i}`), _id: i })])),
    update: async (m: any, id: string, u: any) => { db.set(`${m.name}/${id}`, { ...db.get(`${m.name}/${id}`), ...structuredClone(u.$set) }); },
    replace: async (m: any, id: string, d: any) => { db.set(`${m.name}/${id}`, structuredClone(d)); },
    create: async (m: any, d: any) => { db.set(`${m.name}/new${n++}`, structuredClone(d)); },
  });
  return { db, model, tx };
});
vi.mock('../src/lib/firestoreModel', () => ({ createFirestoreModel: h.model, runModelTransaction: h.tx }));

import { applyStockCount } from '../src/services/stockFix';
import { requiredRole } from '../src/middleware/accessPolicy';

beforeEach(() => {
  h.db.clear();
  h.db.set('frames/f1', { name: 'YRM', stock: 3 });
  h.db.set('frames/f2', { name: 'Two colours', stock: 4, web: { slug: 'x', frameVariants: [{ color: 'a', stock: 2 }, { color: 'b', stock: 2 }] } });
  h.db.set('frames/f3', { name: 'One colour', stock: 9, web: { frameVariants: [{ color: 'a', stock: 2 }] } });
  h.db.set('fragrances/g1', { name: 'Gulab', type: 'attar', stock: 12, variants: [{ label: '6 ml', stock: 5 }, { label: '12 ml', stock: 7 }] });
  h.db.set('stockcounts/frames', { entries: [{ id: 'f1', n: 1 }, { id: 'f2', n: 3 }, { id: 'f9', n: 1 }], startedAt: new Date() });
});

it('sets the counted stock, keeps a record, and leaves unsure items alone', async () => {
  const r = await applyStockCount('frames', { items: [{ id: 'f1', n: 1, was: 3 }, { id: 'f2', n: 3, was: 4 }, { id: 'f3', n: 2, was: 2 }, { id: 'f9', n: 1, was: 1 }] }, 'a@b.c');
  expect(r.changed).toEqual([{ id: 'f1', name: 'YRM', was: 3, now: 1 }]);
  expect(r.skipped.map((s) => [s.id, s.why])).toEqual([['f2', 'colours'], ['f9', 'gone']]);
  expect(h.db.get('frames/f1').stock).toBe(1);
  expect(h.db.get('frames/f2').stock).toBe(4);
  expect(h.db.get('stockcounts/frames').entries).toEqual([{ id: 'f2', n: 3 }]);
  expect([...h.db.entries()].find(([k]) => k.startsWith('stockfixes'))![1]).toMatchObject({ kind: 'frames', by: 'a@b.c', lines: [{ was: 3, now: 1 }] });
});
it('does not undo a bill made while counting', async () => {
  h.db.get('frames/f1').stock = 2;
  const r = await applyStockCount('frames', { items: [{ id: 'f1', n: 3, was: 3 }] });
  expect(r.skipped[0].why).toBe('changed');
  expect(h.db.get('frames/f1').stock).toBe(2);
});
it('all colours gone is certain; a single colour is set with the total, website text kept', async () => {
  await applyStockCount('frames', { items: [{ id: 'f2', n: 0, was: 4 }, { id: 'f3', n: 1, was: 2 }] });
  expect(h.db.get('frames/f2')).toMatchObject({ stock: 0, web: { slug: 'x', frameVariants: [{ stock: 0 }, { stock: 0 }] } });
  expect(h.db.get('frames/f3')).toMatchObject({ stock: 1, web: { frameVariants: [{ color: 'a', stock: 1 }] } });
});
it('two sizes of one fragrance both change, and the total follows', async () => {
  const r = await applyStockCount('fragrance', { items: [{ id: 'g1:6 ml', n: 4, was: 5 }, { id: 'g1:12 ml', n: 9, was: 7 }] });
  expect(r.changed).toHaveLength(2);
  expect(h.db.get('fragrances/g1')).toMatchObject({ stock: 13, variants: [{ stock: 4 }, { stock: 9 }] });
});
it('refuses bad input; only the owner may do it', async () => {
  for (const items of [[], [{ id: 'f1', n: 1.5, was: 3 }], [{ id: 'f1', n: 1, was: 3 }, { id: 'f1', n: 2, was: 3 }]]) await expect(applyStockCount('frames', { items })).rejects.toMatchObject({ status: 400 });
  expect(requiredRole('POST', '/stock-counts/frames/apply')).toBe('admin');
});
