import type { IFragrance } from '../models/Fragrance.model';

/**
 * Spray perfume made from an attar, priced from what it costs to make (asked for by Abbas, 30 Dec 2026):
 *   cost  = attar at its buying price + alcohol-free solvent + bottle + box
 *   price = cost x MARKUP, rounded up to the next Rs 10
 * Solvent, bottle and box are his prices. A change of an attar's cost in the admin changes its sprays.
 */
const ATTAR_SHARE = 0.15;
const SOLVENT_PER_ML = 1.5;
const PACKING: Record<number, { bottle: number; box: number }> = {
  30: { bottle: 33, box: 10 },
  50: { bottle: 48, box: 20 },
  100: { bottle: 68, box: 30 },
};
/** Sold at double the cost: half of the price is left for the shop. */
const MARKUP = 2;
const ROUND_UP_TO = 10;
/** Attar costs and prices are kept per tola. */
const TOLA_ML = 12;
/** Used when no cost is typed in: a little above the dearest known one (22.5% of the selling price), so nothing sells at a loss. */
const ASSUMED_COST = 0.25;

export interface SizePrice { label: string; price: number }
type Attar = Pick<IFragrance, 'costPrice' | 'variants'>;

/** Buying price of 12 ml of the attar that is sold online at `tolaPrice`. `known` is false when it had to be assumed. */
export function attarCost(attar: Attar, tolaPrice: number): { cost: number; known: boolean } {
  // An attar in several grades: the grade with the website's price is the one sold there.
  const grade = (attar.variants ?? []).find((v) => v.sellPrice === tolaPrice && (v.costPrice ?? 0) > 0);
  const cost = grade?.costPrice ?? (attar.variants?.length ? undefined : attar.costPrice);
  return cost && cost > 0 ? { cost, known: true } : { cost: tolaPrice * ASSUMED_COST, known: false };
}

export function sprayCost(ml: number, costOfTola: number): number {
  const { bottle, box } = PACKING[ml];
  return ml * ATTAR_SHARE * (costOfTola / TOLA_ML) + ml * (1 - ATTAR_SHARE) * SOLVENT_PER_ML + bottle + box;
}

export function spraySizes(attar: Attar, attarSizes?: SizePrice[]): SizePrice[] | undefined {
  const tola = attarSizes?.find((s) => parseInt(s.label, 10) === TOLA_ML && s.price > 0);
  if (!tola) return undefined;
  const { cost } = attarCost(attar, tola.price);
  return Object.keys(PACKING).map((ml) => ({
    label: `${ml}ml`,
    price: Math.ceil((sprayCost(Number(ml), cost) * MARKUP) / ROUND_UP_TO) * ROUND_UP_TO,
  }));
}
