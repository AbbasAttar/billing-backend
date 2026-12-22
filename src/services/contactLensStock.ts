/** Contact lens boxes on a bill: the stock change and the line's name. */

/** Boxes left after selling (`qty` negative) or putting back (`qty` positive); never below zero. */
export function moveBoxes(id: string, lens: { stock?: number } | null | undefined, qty: number, pending: Map<string, number>): void {
  if (!lens) return;
  pending.set(id, Math.max(0, (pending.get(id) ?? (lens.stock || 0)) + qty));
}

export const contactLensName = (l: { brand?: string; name?: string } | null | undefined): string =>
  [l?.brand, l?.name].filter(Boolean).join(' ').trim() || 'Contact lens';
