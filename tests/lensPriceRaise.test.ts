import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const db = new Map<string, any>();
  let n = 0;
  const wrap = (v: any) => ({ lean: async () => structuredClone(v), then: (ok: any) => Promise.resolve(structuredClone(v)).then(ok) });
  const model = (name: string) => ({
    name,
    findById: (id: string) => wrap(db.get(`${name}/${id}`) ?? null),
    find: (q: any = {}) => wrap([...db.entries()].filter(([k, v]) => k.startsWith(`${name}/`) && Object.entries(q).every(([f, x]) => v[f] === x)).map(([, v]) => v)),
    create: async (d: any) => { const _id = `r${n++}`; const v = { ...d, _id, createdAt: new Date(Date.now() + n) }; db.set(`${name}/${_id}`, v); return v; },
    findByIdAndUpdate: async (id: string, u: any) => { db.set(`${name}/${id}`, { ...db.get(`${name}/${id}`), ...u.$set }); },
  });
  const tx = (fn: any) => fn({
    get: async (m: any, id: string) => structuredClone(db.get(`${m.name}/${id}`) ?? null),
    replace: async (m: any, id: string, d: any) => { db.set(`${m.name}/${id}`, structuredClone(d)); },
    create: async (m: any, d: any, id: string) => { db.set(`${m.name}/${id}`, { ...structuredClone(d), _id: id }); },
  });
  return { db, model, tx };
});
vi.mock('../src/lib/firestoreModel', () => ({ createFirestoreModel: h.model, runModelTransaction: h.tx }));

import { LensProduct } from '../src/models/LensCatalog.model';
import { requiredRole } from '../src/middleware/accessPolicy';
import { addRaise, applyDueRaises, applyRaise, indiaDay, listRaises, raised, takeBackRaise } from '../src/services/lensPriceRaise';

const P = (LensProduct as any).name;
const srp = (id: string) => h.db.get(`${P}/${id}`).rows[0].prices.c.srp;
beforeEach(() => {
  h.db.clear();
  for (const [id, company, price] of [['a', 'Essilor', 1990], ['b', 'Prime', 450]] as const)
    h.db.set(`${P}/${id}`, { _id: id, company, lensType: 'Single Vision', rows: [{ index: 1.5, prices: { c: { srp: price, cost: 200 } }, colorPrices: { c: { Green: { srp: price, cost: 200 } } } }] });
});

describe('rounding', () => {
  it('rounds to the step, and never the wrong way', () => {
    expect([raised(1990, 5, 10), raised(450, 5, 50), raised(12, 5, 10), raised(1990, -5, 100), raised(0, 5, 10)]).toEqual([2090, 450, 12, 1900, 0]);
  });
});
describe('raising', () => {
  it('today changes only that company, colours too, and can be taken back', async () => {
    const r: any = await addRaise({ percent: 10, roundTo: 10, company: 'Essilor' }, 'me');
    expect(r).toMatchObject({ state: 'done', products: 1 });
    expect([srp('a'), srp('b')]).toEqual([2190, 450]);
    expect(h.db.get(`${P}/a`).rows[0]).toMatchObject({ prices: { c: { cost: 200 } }, colorPrices: { c: { Green: { srp: 2190 } } } });
    expect(await takeBackRaise(r._id)).toEqual({ restored: 1, kept: 0 });
    expect(srp('a')).toBe(1990);
    await expect(takeBackRaise(r._id)).rejects.toMatchObject({ statusCode: 409 });
  });
  it('a later day waits, then runs once', async () => {
    const day = indiaDay(new Date(Date.now() + 3 * 864e5));
    const r: any = await addRaise({ percent: 10, roundTo: 10, withCost: true, from: day });
    expect([r.state, srp('a')]).toEqual(['waiting', 1990]);
    expect(await applyDueRaises()).toBe(false);
    const then = new Date(Date.now() + 3 * 864e5);
    expect(await applyDueRaises(then)).toBe(true);
    await applyRaise(r._id);
    await applyDueRaises(then);
    expect([srp('a'), srp('b'), h.db.get(`${P}/a`).rows[0].prices.c.cost]).toEqual([2190, 500, 220]);
    expect((await listRaises())[0].state).toBe('done');
  });
  it('a stopped run carries on without raising twice', async () => {
    const r: any = await addRaise({ percent: 10, roundTo: 10, from: '2099-01-01' });
    await applyRaise(r._id);
    h.db.get(`lenspriceraises/${r._id}`).state = 'waiting';
    await applyRaise(r._id);
    expect(srp('a')).toBe(2190);
  });
  it('keeps a price you changed by hand', async () => {
    const r: any = await addRaise({ percent: 10, roundTo: 10 });
    h.db.get(`${P}/a`).rows[0].prices.c.srp = 2500;
    expect(await takeBackRaise(r._id)).toEqual({ restored: 1, kept: 1 });
    expect([srp('a'), srp('b')]).toEqual([2500, 450]);
  });
  it('refuses nonsense, and staff', async () => {
    for (const b of [{ percent: 0 }, { percent: 500 }, { percent: 5, roundTo: 7 }, { percent: 5, from: '2020-01-01' }, { percent: 5, company: 'Nobody' }]) await expect(addRaise(b)).rejects.toMatchObject({ statusCode: 400 });
    expect([requiredRole('GET', '/lens-catalog/raises'), requiredRole('POST', '/lens-catalog/raises'), requiredRole('POST', '/lens-catalog/raises/x/undo')]).toEqual(['admin', 'admin', 'admin']);
  });
});
