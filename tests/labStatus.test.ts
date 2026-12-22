import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ updates: [] as any[], deletes: [] as any[] }));
vi.mock('../src/lib/firestoreModel', async (orig) => ({
  ...(await orig<any>()),
  createFirestoreModel: (name: string) => Object.assign(function (d: any) { return { ...d, save: async () => ({ ...d, _id: 'new1', id: 'new1' }) }; }, {
    updateMany: async (f: any, u: any) => { h.updates.push([name, f, u.$set]); return { modifiedCount: f._id?.$in.length ?? 0 }; },
    deleteMany: async (f: any) => { h.deletes.push([name, f]); return { deletedCount: 0 }; },
  }),
}));

import { createDirectLabOrder, updateLabOrderStatus } from '../src/controllers/wholesalerQueue.controller';
import { computeLabFlags } from '../src/models/InvoiceItem.model';

const call = async (body: any) => {
  const res: any = { code: 200, status(c: number) { this.code = c; return this; }, json(b: any) { this.body = b; } };
  const next = vi.fn();
  await updateLabOrderStatus({ body } as any, res, next);
  expect(next).not.toHaveBeenCalled();
  return res;
};
const lensUpdate = () => h.updates.find(([n]) => n === 'invoiceitems');

describe('moving lab jobs', () => {
  beforeEach(() => { h.updates.length = 0; h.deletes.length = 0; });

  it('completes many at once and counts them as closed', async () => {
    const res = await call({ ids: ['a', 'b'], status: 'completed' });
    expect(res.body.updatedCount).toBe(2);
    expect(lensUpdate()[2]).toMatchObject({ labStatus: 'completed', labCompletedDate: expect.any(Date) });
    expect(computeLabFlags({ type: 'opticalLens', labStatus: 'completed' })).toEqual({ isLabItem: true, isOpenLabJob: false });
  });

  it('taking back a send makes the job unsent and drops its pending purchase lines', async () => {
    await call({ ids: ['a'], status: 'pending' });
    expect(lensUpdate()[2]).toMatchObject({ labStatus: 'pending', sentToWholesaler: false, wholesalerOrderDate: null });
    expect(h.deletes).toEqual([['purchaseentries', { importedFrom: { $in: ['a', 'a_re', 'a_le', 'a_be'] }, status: 'pending' }]]);
  });

  it('a received lens receives only its own purchases', async () => {
    await call({ ids: ['a'], status: 'received' });
    const buys = h.updates.filter(([n]) => n === 'purchaseentries');
    expect(buys).toEqual([['purchaseentries', { importedFrom: { $in: ['a', 'a_re', 'a_le', 'a_be'] }, status: 'pending' }, { status: 'received' }]]);
  });

  it('refuses an unknown step', async () => {
    expect((await call({ ids: ['a'], status: 'lost' })).code).toBe(400);
  });

  it('a direct order gives back its id, so it can be marked as sent', async () => {
    const res: any = { status(c: number) { this.code = c; return this; }, json(b: any) { this.body = b; } };
    await createDirectLabOrder({ body: [{ lensType: 'Single Vision' }] } as any, res, vi.fn());
    expect(res.code).toBe(201);
    expect(res.body.items[0]).toMatchObject({ _id: 'new1', labStatus: 'pending' });
  });
});
