/**
 * Spray perfume made from an attar: 25% attar, the rest alcohol-free solvent, in a spray bottle and a box.
 * The customer pays for the attar at its 12 ml rate, plus the solvent, the bottle and the box.
 * Rates given by Abbas on 30 Dec 2026.
 */
const ATTAR_SHARE = 0.25;
const SOLVENT_PER_ML = 1.5;
const PACKING: Record<number, { bottle: number; box: number }> = {
  30: { bottle: 33, box: 10 },
  50: { bottle: 48, box: 20 },
  100: { bottle: 68, box: 30 },
};
/** The attar size whose price sets the rate per ml. */
const RATE_ML = 12;
const ROUND_UP_TO = 10;

export interface SizePrice { label: string; price: number }

export function spraySizes(attarSizes?: SizePrice[]): SizePrice[] | undefined {
  const base = attarSizes?.find((s) => parseInt(s.label, 10) === RATE_ML && s.price > 0);
  if (!base) return undefined;
  return Object.entries(PACKING).map(([ml, { bottle, box }]) => {
    const attar = Number(ml) * ATTAR_SHARE * (base.price / RATE_ML);
    const solvent = Number(ml) * (1 - ATTAR_SHARE) * SOLVENT_PER_ML;
    return { label: `${ml}ml`, price: Math.ceil((attar + solvent + bottle + box) / ROUND_UP_TO) * ROUND_UP_TO };
  });
}
