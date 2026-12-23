import { isCatchAllFragrance } from './catchAllProducts';
import { parseEntryKey } from './wholesaleCatalog';

/** How much each attar, perfume and bakhoor has sold: in the shop and in wholesale, less what came back. */

export interface FragranceSales {
  revenue: number;
  /** Part of the revenue billed as wholesale. */
  wholesale: number;
  /** Sold in the shop, in the product's own unit (tola, bottle, pack). Wholesale units differ, so they are not mixed in. */
  units: number;
  bills: number;
  lastSold: string | null;
  /** Revenue by grade or size, best first; empty when the product has none. */
  options: { label: string; revenue: number }[];
  /** "Attar" and "Wholesale": billed without saying which one, so it can't be ranked. */
  unnamed?: true;
}

const idOf = (v: any): string => (v && typeof v === 'object' ? String(v._id ?? v.id ?? '') : String(v ?? ''));
const round2 = (n: number) => Math.round(n * 100) / 100;

export function buildFragranceSales(invoices: any[], fragrances: any[], legacyWholesale: any[] = []): Record<string, FragranceSales> {
  const products = new Map(fragrances.map((f) => [idOf(f._id), f]));
  const movedTo = new Map(legacyWholesale.filter((w) => w.migratedTo).map((w) => [idOf(w._id), String(w.migratedTo)]));
  // A duplicate merged into another product: its old sales belong to the one that was kept.
  const kept = (id: string) => {
    for (let hops = 0, next = products.get(id)?.mergedInto; next && products.has(String(next)) && hops < 5; hops++, next = products.get(id)?.mergedInto) id = String(next);
    return id;
  };
  const sums = new Map<string, { shop: number; wholesale: number; units: number; bills: Set<string>; last: number; options: Map<string, number> }>();

  for (const inv of invoices) {
    for (const line of inv.items ?? []) {
      if (!line || typeof line !== 'object') continue;
      const isWholesale = !!line.wholesaleItem;
      let id = '';
      let label: string | null = null;
      if (isWholesale) {
        const raw = idOf(line.wholesaleItem);
        const key = parseEntryKey(movedTo.get(raw) ?? raw);
        id = key.fragranceId;
        label = key.optionLabel;
      } else if (line.fragrance) {
        id = idOf(line.fragrance);
        label = line.fragranceGrade || null;
      }
      id = kept(id);
      if (!products.has(id)) continue; // another category, or an old wholesale item that was never a fragrance
      const qty = Math.max(0, (Number(line.quantity) || 1) - (Number(line.returnedQty) || 0));
      if (!qty) continue;
      const money = qty * (Number(line.price) || 0);
      const s = sums.get(id) ?? { shop: 0, wholesale: 0, units: 0, bills: new Set<string>(), last: 0, options: new Map<string, number>() };
      if (isWholesale) s.wholesale += money;
      else {
        s.shop += money;
        s.units += qty;
      }
      s.bills.add(idOf(inv._id));
      s.last = Math.max(s.last, new Date(inv.billDate).getTime() || 0);
      if (label) s.options.set(label, (s.options.get(label) ?? 0) + money);
      sums.set(id, s);
    }
  }

  return Object.fromEntries(
    [...sums].map(([id, s]) => [
      id,
      {
        revenue: Math.round(s.shop + s.wholesale),
        wholesale: Math.round(s.wholesale),
        units: round2(s.units),
        bills: s.bills.size,
        lastSold: s.last ? new Date(s.last).toISOString() : null,
        options: [...s.options].map(([label, r]) => ({ label, revenue: Math.round(r) })).sort((a, b) => b.revenue - a.revenue),
        ...(isCatchAllFragrance(products.get(id)) ? { unnamed: true as const } : {}),
      },
    ]),
  );
}
