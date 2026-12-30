/**
 * The attars most people buy, best first, for "Top sellers" on the website. Worked out from the shop's own
 * bills. Only the order leaves the server: no counts, amounts or customers.
 */
const DAYS = 120;
/** Fewer bills than this is chance, not a favourite. */
const LEAST_BILLS = 3;
const MOST = 12;
const KEEP_MS = 6 * 60 * 60 * 1000;

const idOf = (v: any): string | undefined => (typeof v === 'string' ? v : v?._id?.toString?.() ?? v?.id);

/** Counts bills, not tolas, so one big order does not make a favourite. Tolas only settle a tie. */
export function rankAttars(items: any[]): string[] {
  const sold = new Map<string, { bills: Set<string>; tolas: number }>();
  for (const it of items) {
    const bill = idOf(it.invoice);
    const web = it.fragrance?.web;
    if (!bill || it.returnedQty || it.fragrance?.type !== 'attar' || it.fragrance.isArchived || !web?.isPublished || !web.slug) continue;
    const row = sold.get(web.slug) ?? { bills: new Set<string>(), tolas: 0 };
    row.bills.add(bill);
    row.tolas += Number(it.quantity) || 0;
    sold.set(web.slug, row);
  }
  return [...sold]
    .filter(([, r]) => r.bills.size >= LEAST_BILLS)
    .sort(([, a], [, b]) => b.bills.size - a.bills.size || b.tolas - a.tolas)
    .slice(0, MOST)
    .map(([slug]) => slug);
}

let kept: { at: number; slugs: string[] } | null = null;

export async function getTopAttars(): Promise<string[]> {
  if (kept && Date.now() - kept.at < KEEP_MS) return kept.slugs;
  const { InvoiceItem } = await import('../models/InvoiceItem.model');
  const items = (await InvoiceItem.find({ createdAt: { $gte: new Date(Date.now() - DAYS * 86_400_000) } })
    .populate('fragrance', 'web type isArchived')
    .lean()) as any[];
  kept = { at: Date.now(), slugs: rankAttars(items) };
  return kept.slugs;
}
