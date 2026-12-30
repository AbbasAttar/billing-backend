import { describe, expect, it } from 'vitest';
import { rankAttars } from '../src/services/topAttars';

const attar = (slug: string, more = {}) => ({ type: 'attar', web: { slug, isPublished: true }, ...more });
const sold = (fragrance: any, bills: string[], quantity = 0.25, more = {}) => bills.map((invoice) => ({ fragrance, invoice, quantity, ...more }));

describe('top attars', () => {
  it('puts the one on most bills first, not the one sold in the biggest amount', () => {
    expect(rankAttars([...sold(attar('kamal'), ['1', '2', '3'], 5), ...sold(attar('gulab'), ['1', '2', '3', '4'])])).toEqual(['gulab', 'kamal']);
  });
  it('counts a bill once and settles a tie by amount', () => {
    expect(rankAttars([...sold(attar('a'), ['1', '1', '1', '2']), ...sold(attar('b'), ['1', '2', '3'], 1), ...sold(attar('c'), ['1', '2', '3'], 2)])).toEqual(['c', 'b']);
  });
  it('leaves out returns, other products, and attars that are not on the website', () => {
    const three = ['1', '2', '3'];
    expect(rankAttars([
      ...sold(attar('returned'), three, 1, { returnedQty: 1 }),
      ...sold(attar('hidden', { web: { slug: 'hidden', isPublished: false } }), three),
      ...sold(attar('old', { isArchived: true }), three),
      ...sold({ type: 'perfume', web: { slug: 'spray', isPublished: true } }, three),
      { invoice: '1', quantity: 1 },
    ])).toEqual([]);
  });
});
