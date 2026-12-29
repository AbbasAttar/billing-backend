import { describe, expect, it } from 'vitest';
import { orderPaid, toOnlineRow } from '../src/controllers/invoiceList.controller';

const order = { _id: 'o', total: 120, status: 'paid', tokenAmount: 0, lensQuotePending: false, createdAt: '2026-12-29T15:06:00Z', paidAt: '2026-12-29T15:07:00Z', updatedAt: '2026-12-31T05:00:00Z' };

describe('website order in the bill list', () => {
  it('stays paid in full while it is packed and sent', () => {
    for (const status of ['paid', 'preparing', 'ready', 'dispatched', 'fulfilled']) expect(orderPaid({ ...order, status })).toBe(120);
    expect(orderPaid({ ...order, status: 'pending' })).toBe(0);
  });
  it('counts only the token while a lens balance is open', () => {
    const lens = { ...order, total: 900, tokenAmount: 200, lensQuotePending: true, status: 'ready' };
    expect(orderPaid(lens)).toBe(200);
    expect(orderPaid({ ...lens, balancePaid: true })).toBe(900);
  });
  it('keeps the payment on the day the money came', () => {
    expect(toOnlineRow({ ...order, status: 'ready' }).payments[0]).toMatchObject({ amount: 120, date: '2026-12-29T15:07:00.000Z' });
    expect(toOnlineRow({ ...order, paidAt: undefined }).payments[0].date).toBe('2026-12-29T15:06:00.000Z');
  });
});
