import { beforeEach, describe, expect, it, vi } from 'vitest';

/** In-memory stand-in for firestoreModel: enough of the model and transaction API for the bill controller. */
const h = vi.hoisted(() => {
  const db = new Map<string, Map<string, any>>();
  const col = (n: string) => db.get(n) ?? db.set(n, new Map()).get(n)!;
  let seq = 0;
  const copy = (v: any) => (v ? structuredClone(v) : v);
  const query = (rows: any) => {
    const q: any = { then: (ok: any, no: any) => Promise.resolve(copy(rows)).then(ok, no) };
    for (const m of ['sort', 'limit', 'skip', 'populate', 'lean', 'select']) q[m] = () => q;
    return q;
  };
  const model = (name: string, opts: any = {}) => {
    const match = (f: any) => [...col(name).values()].filter((d) => Object.entries(f ?? {}).every(([k, v]) => typeof v === 'object' && v !== null ? true : d[k] === v));
    return {
      name, opts,
      findById: (id: string) => query(col(name).get(String(id)) ?? null),
      findOne: (f: any) => query(match(f)[0] ?? null),
      find: (f: any) => query(match(f)),
      countDocuments: async (f: any) => match(f).length,
      deleteMany: async () => ({}),
      updateMany: async () => ({}),
      create: async (d: any) => { const id = `n${++seq}`; const doc = { ...d, id, _id: id }; col(name).set(id, doc); return doc; },
    };
  };
  const tx = async (fn: any) => {
    let wrote = false;
    const read = () => { if (wrote) throw new Error('read after write'); };
    const hook = async (m: any, payload: any, full: boolean, existing: any) => { await m.opts.beforeWrite?.(payload, { full, getExisting: async () => existing }); return payload; };
    const t = {
      get: async (m: any, id: string) => { read(); return copy(col(m.name).get(String(id)) ?? null); },
      getMany: async (m: any, ids: string[]) => { read(); return new Map(ids.filter((i) => col(m.name).has(i)).map((i) => [i, copy(col(m.name).get(i))])); },
      query: async () => { read(); return []; },
      newId: () => `inv${++seq}`,
      create: async (m: any, d: any, id = `d${++seq}`) => { const doc = await hook(m, { ...d, id, _id: id }, true, null); wrote = true; col(m.name).set(id, copy(doc)); return doc; },
      update: async (m: any, id: string, u: any) => { const cur = col(m.name).get(id); const p = await hook(m, { ...(u.$set ?? u) }, false, cur); wrote = true; col(m.name).set(id, { ...cur, ...p }); },
      replace: async (m: any, id: string, d: any) => { const doc = await hook(m, { ...d }, true, null); wrote = true; col(m.name).set(id, copy(doc)); },
      delete: (m: any, id: string) => { wrote = true; col(m.name).delete(id); },
    };
    return fn(t);
  };
  return { db, col, model, tx };
});
vi.mock('../src/lib/firestoreModel', async (orig) => ({ ...(await orig<any>()), createFirestoreModel: h.model, runModelTransaction: h.tx }));
vi.mock('../src/controllers/purchaseEntry.controller', () => ({ createPendingPurchasesForInvoice: vi.fn(), invalidateInvoiceLookupCache: vi.fn() }));

import { ContactLens } from '../src/models/ContactLens.model';
import { Customer } from '../src/models/Customer.model';
import { createInvoice, deleteInvoice, getOpenPickups, removeItemFromInvoice, setPickup, updateItemInInvoice } from '../src/controllers/invoice.controller';

const call = async (fn: any, req: any) => {
  let status = 200, body: any;
  const res: any = { status: (s: number) => { status = s; return res; }, json: (b: any) => { body = b; return res; } };
  await fn({ params: {}, body: {}, user: { role: 'admin' }, ...req }, res, (e: any) => { throw e; });
  return { status, body };
};
const lens = () => h.col((ContactLens as any).name).get('cl1');
const line = { type: 'contactLens', contactLens: 'cl1', itemName: 'Acme Daily, RE -2.00', contactPower: 'RE -2.00', quantity: 2, price: 900 };

beforeEach(() => {
  h.db.clear();
  h.col((ContactLens as any).name).set('cl1', { id: 'cl1', _id: 'cl1', brand: 'Acme', name: 'Daily', stock: 5, costPrice: 600 });
  h.col((Customer as any).name).set('c1', { id: 'c1', _id: 'c1', name: 'Test Person' });
});
const make = (extra: any = {}) => call(createInvoice, { body: { customer: 'c1', discount: 0, items: [line], pickup: { state: 'waiting', promisedDay: '2026-12-25' }, ...extra } });

describe('contact lens on a bill', () => {
  it('takes the boxes, keeps cost and power, and waits for pickup', async () => {
    const { status, body } = await make();
    expect(status).toBe(201);
    expect(lens().stock).toBe(3);
    expect(body).toMatchObject({ total: 1800, totalCogs: 1200, pickupOpen: true, pickup: { state: 'waiting', promisedDay: '2026-12-25' } });
    const item = [...h.db.values()].flatMap((m) => [...m.values()]).find((d) => d.type === 'contactLens');
    expect(item).toMatchObject({ itemName: 'Acme Daily, RE -2.00', unit: 'box', costPrice: 600, contactPower: 'RE -2.00', isLabItem: false });
  });
  it('puts boxes back when the bill is deleted', async () => {
    const { body } = await make();
    await call(deleteInvoice, { params: { id: body._id } });
    expect(lens().stock).toBe(5);
  });
  it('follows a quantity change and a removed line', async () => {
    const { body } = await make({ items: [line, { ...line, quantity: 1 }] });
    expect(lens().stock).toBe(2);
    await call(updateItemInInvoice, { params: { id: body._id, itemId: body.items[0] }, body: { quantity: 1, price: 900 } });
    expect(lens().stock).toBe(3);
    await call(removeItemFromInvoice, { params: { id: body._id, itemIndex: '1' } });
    expect(lens().stock).toBe(4);
  });
  it('lists waiting bills until handed over', async () => {
    const { body } = await make();
    expect((await call(getOpenPickups, {})).body).toHaveLength(1);
    await call(setPickup, { params: { id: body._id }, body: { state: 'done' } });
    expect((await call(getOpenPickups, {})).body).toHaveLength(0);
    expect((await call(setPickup, { params: { id: body._id }, body: { state: 'lost' } })).status).toBe(400);
  });
  it('a bill without pickup is not put on the list', async () => {
    const { body } = await make({ pickup: undefined });
    expect(body.pickup).toBeUndefined();
    expect((await call(getOpenPickups, {})).body).toHaveLength(0);
  });
  it('refuses a bad pickup before anything is written', async () => {
    expect((await make({ pickup: { state: 'waiting', promisedDay: 'soon' } })).status).toBe(400);
    expect(lens().stock).toBe(5);
  });
});
