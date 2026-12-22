import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const db = new Map<string, any>();
  const tx = (fn: any) => fn({
    get: async (_m: any, id: string) => (db.has(id) ? structuredClone(db.get(id)) : null),
    update: async (_m: any, id: string, u: any) => { db.set(id, { ...db.get(id), ...structuredClone(u.$set) }); },
  });
  return { db, tx };
});
vi.mock('../src/lib/firestoreModel', () => ({ createFirestoreModel: () => ({}), runModelTransaction: h.tx }));

import { leftOn } from '../src/models/FittingStatement.model';
import { addFittingPayment, clearFittingPayments, removeFittingPayment, settleFittingStatement } from '../src/services/fittingPayments';
import { buildFittingInsights } from '../src/services/fittingInsights';

const pay = (id: string, amount: number) => addFittingPayment('s', { id, amount, method: 'upi', date: '2026-12-20' });
beforeEach(() => { h.db.clear(); h.db.set('s', { _id: 's', party: 'p', total: 5000, status: 'unpaid', issuedAt: new Date('2026-12-01') }); });

describe('part payments', () => {
  it('stays unpaid until the last rupee, and the same press counts once', async () => {
    await pay('a', 2000);
    await pay('a', 2000);
    expect(leftOn(h.db.get('s'))).toBe(3000);
    expect(h.db.get('s').status).toBe('unpaid');
    await expect(pay('b', 3001)).rejects.toMatchObject({ statusCode: 400 });
    expect(await pay('b', 3000)).toMatchObject({ status: 'paid', paymentMethod: 'upi' });
    await expect(pay('c', 1)).rejects.toThrow('already paid');
    await removeFittingPayment('s', 'a');
    expect(leftOn(h.db.get('s'))).toBe(2000);
    expect(h.db.get('s')).toMatchObject({ status: 'unpaid', paidAt: null });
  });
  it('refuses nothing, less than nothing and unknown statements', async () => {
    for (const n of [0, -5, NaN]) expect(() => pay('x', n)).toThrow();
    await expect(addFittingPayment('none', { id: 'a', amount: 1 })).rejects.toMatchObject({ statusCode: 404 });
  });
  it('a statement paid before part payments keeps its money, and old buttons still work', async () => {
    h.db.set('s', { ...h.db.get('s'), status: 'paid', paidAt: new Date('2026-12-05'), paymentMethod: 'cash' });
    expect(leftOn(h.db.get('s'))).toBe(0);
    await expect(pay('z', 10)).rejects.toThrow('already paid');
    await clearFittingPayments('s');
    await pay('a', 1000);
    await settleFittingStatement('s', { paymentMethod: 'cheque' });
    expect(h.db.get('s').payments.map((p: any) => p.amount)).toEqual([1000, 4000]);
    expect(h.db.get('s').status).toBe('paid');
  });
  it('insights count each part on its own day', async () => {
    const s = { party: 'p', total: 5000, status: 'unpaid', payments: [{ amount: 1000, date: '2026-11-01' }, { amount: 500, date: '2026-12-10' }] };
    const r = buildFittingInsights({ jobs: [], previousJobs: [], openJobs: [], parties: [{ _id: 'p', name: 'A' }] as any, statements: [s], from: new Date('2026-12-01'), now: new Date('2026-12-22') });
    expect([r.collected, r.unpaidTotal, r.byParty[0].unpaidTotal]).toEqual([500, 3500, 3500]);
  });
});
