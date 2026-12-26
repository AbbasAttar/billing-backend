import { expect, it } from 'vitest';
import { jobOf, lineCost, pickLabOrders } from '../src/services/labHistory';

const day = (d: string) => `2026-${d}T06:00:00.000Z`;
const item = (id: string, x: object) => ({ _id: id, createdAt: day('08-01'), labStatus: 'completed', fulfillmentSource: 'stock', sentToWholesaler: false, ...x });

it('keeps only lenses given to a wholesaler, newest first, with supplier and cost', () => {
  const rows = pickLabOrders(
    [
      item('sent', { sentToWholesaler: true, wholesalerOrderDate: day('11-20') }),
      item('old', { fulfillmentSource: 'ordered' }),
      item('bought', {}),
      item('shelf', { labStatus: 'fitted' }),
      item('local', { fulfillmentSource: 'local' }),
      item('waiting', { labStatus: 'pending', fulfillmentSource: 'ordered' }),
      item('off', { labStatus: 'cancelled', sentToWholesaler: true }),
    ],
    [
      { importedFrom: 'bought_re', eye: 'right', qty: 1, unitCost: 100, costPerPair: 200, supplier: 'Shree Nath', purchaseDate: day('09-05') },
      { importedFrom: 'bought_le', eye: 'left', qty: 1, unitCost: 100, costPerPair: 200, purchaseDate: day('09-05') },
      { importedFrom: 'sent_re', eye: 'right', qty: 1, unitCost: 90 },
      { importedFrom: 'sent_le', eye: 'left', qty: 1, unitCost: null },
    ],
  );
  expect(rows.map((r) => r.item._id)).toEqual(['sent', 'bought', 'old']);
  expect(rows[1].facts).toMatchObject({ supplier: 'Shree Nath', cost: 200, costPerPair: 200, dateSaved: true });
  expect(rows[0].facts.cost).toBeNull(); // one eye has no cost yet
  expect(rows[2].facts).toMatchObject({ dateSaved: false, cost: null });
});

it('costs a line per lens, or per pair when it covers both eyes', () => {
  expect(lineCost({ eye: 'right', qty: 2, unitCost: 80 })).toBe(160);
  expect(lineCost({ eye: 'both', qty: 1, unitCost: 300, costPerPair: 300 })).toBe(300);
  expect(jobOf('abc_be')).toBe('abc');
});
