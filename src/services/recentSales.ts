/**
 * What the shop sold lately, for "Just bought at our shop" on the website. Real bill lines only, and
 * nothing that points to a person or to the takings: no name, bill number, price or count of sales.
 */
export interface RecentSale {
  kind: 'attar' | 'lens';
  /** Attar: its page on the website. */
  slug?: string;
  /** Attar: how much was bought, when it is a bottle size. */
  ml?: number;
  /** Lens: the coating the website has a picture of, and the lens type. */
  coating?: 'arc' | 'blue' | 'sun';
  lensType?: string;
  /** Day of the bill in India, yyyy-mm-dd. */
  on: string;
}

const BOTTLES = [3, 6, 12];
const ML_PER_TOLA = 12;

const coatingOf = (it: any): RecentSale['coating'] | null => {
  const text = `${it.lensCoating ?? ''} ${it.lensName ?? ''}`.toLowerCase();
  if (/blue/.test(text)) return 'blue';
  if (/photo|transition|sun\s?dark/.test(text)) return 'sun';
  if (/anti.?(reflect|glare)|\barc?\b/.test(text)) return 'arc';
  return null;
};

const indiaDay = (d: Date) => new Date(d.getTime() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);

/** Newest first; each attar and each lens coating once. */
export function pickRecentSales(items: any[], limit = 8): RecentSale[] {
  const out: RecentSale[] = [];
  const seen = new Set<string>();
  const lines = items
    // A line without a bill is a lab job or a wholesale order, and a returned one is not a sale.
    .filter((it) => it.invoice && it.createdAt && !it.returnedQty && it.labStatus !== 'cancelled')
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  for (const it of lines) {
    const on = indiaDay(new Date(it.createdAt));
    const slug = it.fragrance?.web?.slug;
    let sale: RecentSale | null = null;
    if (slug && it.fragrance.web.isPublished) {
      const ml = Math.round(Number(it.quantity) * ML_PER_TOLA);
      sale = { kind: 'attar', slug, ...(BOTTLES.includes(ml) ? { ml } : {}), on };
    } else if (it.lensName || it.lensCategory || it.opticalLens) {
      const coating = coatingOf(it);
      if (coating) sale = { kind: 'lens', coating, ...(it.lensCategory ? { lensType: String(it.lensCategory) } : {}), on };
    }
    if (!sale) continue;
    const key = sale.slug ?? sale.coating!;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(sale);
    if (out.length === limit) break;
  }
  return out;
}

const DAYS = 21;
const KEEP_MS = 60 * 60 * 1000;
let kept: { at: number; sales: RecentSale[] } | null = null;

export async function getRecentSales(): Promise<RecentSale[]> {
  if (kept && Date.now() - kept.at < KEEP_MS) return kept.sales;
  const { InvoiceItem } = await import('../models/InvoiceItem.model');
  const items = (await InvoiceItem.find({ createdAt: { $gte: new Date(Date.now() - DAYS * 86_400_000) } })
    .populate('fragrance', 'web')
    .lean()) as any[];
  kept = { at: Date.now(), sales: pickRecentSales(items, 16) };
  return kept.sales;
}
