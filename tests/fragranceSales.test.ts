import { expect, it } from 'vitest';
import { buildFragranceSales } from '../src/services/fragranceSales';
import { entryKey } from '../src/services/wholesaleCatalog';

const products = [{ _id: 'g', name: 'Gulab' }, { _id: 'k', name: 'Kasturi' }, { _id: 'a', name: 'Attar' }];
const bill = (id: string, day: string, items: any[]) => ({ _id: id, billDate: `2026-12-${day}T10:00:00Z`, items });

it('adds shop and wholesale, by grade, and takes off what came back', () => {
  const r = buildFragranceSales(
    [
      bill('1', '01', [{ fragrance: 'g', fragranceGrade: 'Grade 1', quantity: 0.5, price: 600 }, { frame: 'f', quantity: 1, price: 900 }]),
      bill('2', '05', [{ fragrance: { _id: 'g' }, fragranceGrade: 'Grade 2', quantity: 3, returnedQty: 1, price: 250 }, { wholesaleItem: entryKey('g', 'Grade 2'), quantity: 2, price: 1000 }]),
      bill('3', '03', [{ wholesaleItem: 'old', quantity: 1, price: 700 }, { wholesaleItem: 'gone', quantity: 1, price: 50 }, null, 'x']),
      bill('4', '04', [{ fragrance: 'k', quantity: 1, returnedQty: 1, price: 400 }, { fragrance: 'a', quantity: 1, price: 300 }]),
    ],
    products,
    [{ _id: 'old', migratedTo: entryKey('g', null) }, { _id: 'gone' }],
  );
  expect(r.g).toEqual({
    revenue: 300 + 500 + 2000 + 700, wholesale: 2700, units: 2.5, bills: 3, lastSold: '2026-12-05T10:00:00.000Z',
    options: [{ label: 'Grade 2', revenue: 2500 }, { label: 'Grade 1', revenue: 300 }],
  });
  expect(r.k).toBeUndefined();
  expect(r.a).toMatchObject({ revenue: 300, unnamed: true });
  expect(Object.keys(r).sort()).toEqual(['a', 'g']);
});

it('counts a merged duplicate under the product that was kept', () => {
  const r = buildFragranceSales([bill('1', '01', [{ fragrance: 'g2', quantity: 1, price: 100 }, { fragrance: 'g', quantity: 1, price: 50 }])], [...products, { _id: 'g2', name: 'Gulab', mergedInto: 'g' }]);
  expect(r.g).toMatchObject({ revenue: 150, bills: 1 });
  expect(r.g2).toBeUndefined();
});
