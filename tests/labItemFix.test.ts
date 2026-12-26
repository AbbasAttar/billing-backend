import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ item: {} as any, lines: [] as any[], saved: null as any, updates: [] as any[], added: [] as any[] }));
vi.mock('../src/lib/firestoreModel', async (orig) => {
  const q = (v: any) => ({ lean: async () => v, then: (r: any, e: any) => Promise.resolve(v).then(r, e) });
  return {
    ...(await orig<any>()),
    createFirestoreModel: (name: string) => ({
      findById: () => q(name === 'invoiceitems' ? h.item : null),
      findOne: () => q({ _id: 'b1', invoiceNumber: 'INV7' }),
      find: () => q(name === 'purchaseentries' ? h.lines : []),
      updateMany: async (f: any, u: any) => { h.updates.push([f._id.$in[0], u.$set]); return { modifiedCount: 1 }; },
      insertMany: async (l: any[]) => { h.added.push(...l); },
    }),
  };
});
import { updateLabOrderItem } from '../src/controllers/wholesalerQueue.controller';

const call = async (body: any, role = 'admin') => {
  const res: any = { code: 200, status(c: number) { this.code = c; return this; }, json(b: any) { this.body = b; } };
  const next = vi.fn();
  await updateLabOrderItem({ params: { id: 'i1' }, body, user: { role } } as any, res, next);
  expect(next).not.toHaveBeenCalled();
  return res;
};
beforeEach(() => {
  h.updates.length = 0; h.added.length = 0; h.saved = null;
  h.lines = [{ _id: 'p1', eye: 'right' }, { _id: 'p2', eye: 'left' }];
  h.item = { _id: 'i1', labStatus: 'completed', sentToWholesaler: true, lensType: 'Single Vision', quantity: 1, rightSpherical: -1, isSameNumber: true, save: async () => { h.saved = { ...h.item }; } };
});

it('changes one eye without touching the other, and its purchase line follows', async () => {
  await call({ leftSpherical: -2, lensType: 'Bifocal' });
  expect(h.saved).toMatchObject({ rightSpherical: -1, leftSpherical: -2, isSameNumber: false, lensType: 'Bifocal' });
  expect(h.updates).toMatchObject([['p1', { sph: -1, lensType: 'Bifocal' }], ['p2', { sph: -2 }]]);
});

it('saves supplier and cost on the purchase lines, and makes them when an old order has none', async () => {
  await call({ supplier: ' Shree Nath ', costPerPair: 250 });
  expect(h.updates[0][1]).toMatchObject({ supplier: 'Shree Nath', costPerPair: 250, unitCost: 125 });
  h.lines = [];
  await call({ costPerPair: 250 });
  expect(h.added.map((l) => [l.importedFrom, l.status, l.unitCost, l.supplierInvoiceRef])).toEqual([['i1_re', 'received', 125, 'INV7'], ['i1_le', 'received', 125, 'INV7']]);
});

it('refuses a cost from staff, and bad numbers', async () => {
  expect((await call({ costPerPair: 1 }, 'staff')).code).toBe(403);
  expect((await call({ rightSpherical: 'x' })).code).toBe(400);
  expect(h.saved).toBeNull();
});
