/** Every lens order that went to a wholesaler, with who made it and what it cost, from the lens jobs and their purchase lines. */

const idOf = (v: any): string => (v && typeof v === 'object' ? String(v._id ?? v.id ?? '') : String(v ?? ''));
const time = (v: any): number => (v ? new Date(v).getTime() || 0 : 0);

/** The lens job a purchase line was made from (`<item>_re`, `<item>_le`, `<item>_be`, or the bare id). */
export const jobOf = (importedFrom: unknown): string => String(importedFrom ?? '').replace(/_(re|le|be)$/, '');

/** Cost of one purchase line: per lens for one eye, per pair when it covers both. */
export function lineCost(p: { eye?: string; qty?: number; unitCost?: number | null; costPerPair?: number | null }): number {
  const pair = Number(p.costPerPair) > 0 ? Number(p.costPerPair) : Number(p.unitCost) * 2 || 0;
  const one = Number(p.unitCost) > 0 ? Number(p.unitCost) : pair / 2;
  return (Number(p.qty) || 1) * (p.eye === 'both' ? pair : one);
}

export interface LabOrderFacts {
  /** When it went out; from the purchase or the bill when that day was not saved. */
  orderedAt: Date;
  /** False when `orderedAt` is only the bill's day. */
  dateSaved: boolean;
  supplier: string | null;
  /** What the wholesaler charged, for the whole order. Null: not typed yet. */
  cost: number | null;
  costPerPair: number | null;
}

/**
 * Which lens jobs were given to a wholesaler, newest first. Left out: cancelled ones, those still to order,
 * lenses from the shop's own stock and ones bought from a local shop (unless a purchase says otherwise).
 */
export function pickLabOrders(items: any[], purchases: any[]): { item: any; facts: LabOrderFacts }[] {
  const lines = new Map<string, any[]>();
  for (const p of purchases) {
    const job = jobOf(p.importedFrom);
    if (job) lines.set(job, [...(lines.get(job) ?? []), p]);
  }
  const out: { item: any; facts: LabOrderFacts }[] = [];
  for (const item of items) {
    if (item.labStatus === 'cancelled') continue;
    const bought = lines.get(idOf(item)) ?? [];
    const waiting = !item.labStatus || item.labStatus === 'pending';
    const given = !!item.sentToWholesaler || !!item.wholesalerOrderDate || bought.length > 0 || (item.fulfillmentSource === 'ordered' && !waiting);
    if (!given) continue;
    const saved = item.wholesalerOrderDate ?? bought.find((p) => p.wholesalerOrderDate)?.wholesalerOrderDate ?? bought.find((p) => p.purchaseDate)?.purchaseDate ?? null;
    const costs = bought.map(lineCost);
    const priced = bought.find((p) => lineCost(p) > 0);
    out.push({
      item,
      facts: {
        orderedAt: new Date(saved ?? item.createdAt ?? 0),
        dateSaved: !!saved,
        supplier: bought.find((p) => p.supplier)?.supplier ?? null,
        // One eye without a cost would make the order look cheap.
        cost: costs.length && costs.every((c) => c > 0) ? Math.round(costs.reduce((s, c) => s + c, 0) * 100) / 100 : null,
        costPerPair: priced ? Number(priced.costPerPair) || Number(priced.unitCost) * 2 : null,
      },
    });
  }
  return out.sort((a, b) => time(b.facts.orderedAt) - time(a.facts.orderedAt));
}
