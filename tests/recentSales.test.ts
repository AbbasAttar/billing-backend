import { describe, expect, it } from 'vitest';
import { pickRecentSales } from '../src/services/recentSales';

const line = (x: object) => ({ invoice: 'i1', quantity: 1, createdAt: '2026-12-28T06:00:00Z', ...x });
const attar = (slug: string, x: object = {}) => line({ fragrance: { web: { slug, isPublished: true } }, ...x });

describe('recent sales for the website', () => {
  it('shows attars and coated lenses, newest first, each once', () => {
    const r = pickRecentSales([
      attar('oud', { quantity: 0.25, createdAt: '2026-12-26T06:00:00Z' }),
      attar('oud', { quantity: 0.5, createdAt: '2026-12-27T19:00:00Z' }),
      line({ lensCategory: 'Single Vision', lensCoating: 'Blue Block' }),
      line({ lensCategory: 'Bifocal', lensCoating: 'Hard Coat' }),
      attar('box', { quantity: 25 }),
    ]);
    expect(r).toEqual([
      { kind: 'lens', coating: 'blue', lensType: 'Single Vision', on: '2026-12-28' },
      { kind: 'attar', slug: 'box', on: '2026-12-28' },
      { kind: 'attar', slug: 'oud', ml: 6, on: '2026-12-28' },
    ]);
  });

  it('leaves out returns, cancelled jobs and lines without a bill, and never passes on who or how much', () => {
    expect(pickRecentSales([attar('a', { returnedQty: 1 }), attar('b', { invoice: null }), line({ lensCategory: 'Bifocal', lensCoating: 'Blue Cut', labStatus: 'cancelled' })])).toEqual([]);
    const [r] = pickRecentSales([attar('a', { userName: 'Sana', price: 800, invoiceNumber: '12' })]);
    expect(Object.keys(r).sort()).toEqual(['kind', 'ml', 'on', 'slug']);
  });
});
