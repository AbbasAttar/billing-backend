import { describe, it, expect } from 'vitest';
import { billDue, totalsByCustomer } from '../src/services/customerTotals';

describe('customer totals', () => {
  it('works out what is owed on a bill, write-offs included', () => {
    expect(billDue({ total: 1000, payments: [{ amount: 400 }, { amount: 100, writeoff: 50 }] })).toBe(450);
    expect(billDue({ total: 500, payments: [{ amount: 600 }] })).toBe(0);
    expect(billDue({ total: 300 })).toBe(300);
  });

  it('adds bills, spend, dues and the last visit per customer', () => {
    const t = totalsByCustomer([
      { customer: 'c1', total: 1000, payments: [{ amount: 1000 }], billDate: '2026-01-05T10:00:00Z' },
      { customer: { _id: 'c1' }, total: 600, payments: [{ amount: 200 }], billDate: new Date('2026-12-01T10:00:00Z') },
      { customer: 'c2', total: 300, payments: [], createdAt: '2026-06-01T10:00:00Z' },
      { customer: null, total: 999 },
    ]);
    expect(t.get('c1')).toEqual({ bills: 2, spent: 1600, due: 400, lastVisit: '2026-12-01T10:00:00.000Z' });
    expect(t.get('c2')).toEqual({ bills: 1, spent: 300, due: 300, lastVisit: '2026-06-01T10:00:00.000Z' });
    expect(t.size).toBe(2);
  });
});
