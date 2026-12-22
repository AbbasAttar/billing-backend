import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const db = new Map<string, any>();
  const model = (name: string) => ({ name, findById: (id: string) => ({ lean: async () => db.get(`${name}/${id}`) ?? null }) });
  const tx = (fn: any) => fn({
    get: async (m: any, id: string) => db.get(`${m.name}/${id}`) ?? null,
    replace: async (m: any, id: string, d: any) => { db.set(`${m.name}/${id}`, structuredClone(d)); },
  });
  return { db, model, tx };
});
vi.mock('../src/lib/firestoreModel', () => ({ createFirestoreModel: h.model, runModelTransaction: h.tx }));

import { requiredRole } from '../src/middleware/accessPolicy';
import { changeStockCount, getStockCounts, saveDayClose } from '../src/services/shopRecords';

beforeEach(() => h.db.clear());

describe('closing the day', () => {
  const body = { counted: 2500, expected: 2600, leave: 500, reason: 'tea' };
  it('saves one record a day; moving old counts up never overwrites', async () => {
    await saveDayClose('2026-12-22', body, 'a@b.c');
    await saveDayClose('2026-12-22', { ...body, counted: 9000, onlyIfNew: true });
    expect(h.db.get('daycloses/2026-12-22')).toMatchObject({ counted: 2500, closedBy: 'a@b.c' });
    await saveDayClose('2026-12-22', { ...body, counted: 2600 });
    expect(h.db.get('daycloses/2026-12-22').counted).toBe(2600);
  });
  it('refuses wrong days and amounts', async () => {
    await expect(saveDayClose('22-12-2026', body)).rejects.toMatchObject({ status: 400 });
    await expect(saveDayClose('2026-12-22', { ...body, counted: 'x' })).rejects.toMatchObject({ status: 400 });
    await expect(saveDayClose('2026-12-22', { ...body, leave: 3000 })).rejects.toMatchObject({ status: 400 });
  });
});

describe('shelf count', () => {
  it('merges changes from two laptops, and clear really empties it', async () => {
    await changeStockCount('frames', { set: { a: 2 } });
    await changeStockCount('frames', { set: { b: 0, 'x:6 ml': 4 } });
    expect((await getStockCounts()).frames).toEqual({ a: 2, b: 0, 'x:6 ml': 4 });
    await changeStockCount('frames', { clear: true });
    expect((await getStockCounts()).frames).toEqual({});
  });
  it('refuses unknown kinds and half pieces', async () => {
    await expect(changeStockCount('shoes', {})).rejects.toMatchObject({ status: 400 });
    await expect(changeStockCount('frames', { set: { a: 1.5 } })).rejects.toMatchObject({ status: 400 });
  });
});

it('only the owner can reach these', () => {
  expect([requiredRole('GET', '/day-closes'), requiredRole('PUT', '/day-closes/2026-12-22'), requiredRole('PATCH', '/stock-counts/frames')]).toEqual(['admin', 'admin', 'admin']);
});
