/**
 * Money and visit totals for every customer, from one pass over the bills. Used by the
 * admin's customer directory (filters like "Has dues" and "Not seen 6 months").
 */

export interface CustomerTotals {
  bills: number;
  spent: number;
  due: number;
  /** Last bill date, ISO, or null without bills. */
  lastVisit: string | null;
}

const idOf = (v: any): string | null => {
  if (!v) return null;
  if (typeof v === 'string') return v;
  const id = v._id || v.id;
  return id ? String(id) : null;
};

const timeOf = (inv: any): number => {
  const v = inv.billDate ?? inv.createdAt;
  const d = v instanceof Date ? v : typeof v?.toDate === 'function' ? v.toDate() : new Date(v ?? 0);
  return Number.isNaN(d.getTime()) ? 0 : d.getTime();
};

/** What is still owed on one bill: total less payments and write-offs, never below 0. */
export const billDue = (inv: any): number => {
  const paid = (inv.payments || []).reduce((s: number, p: any) => s + (Number(p?.amount) || 0) + (Number(p?.writeoff) || 0), 0);
  return Math.max(0, (Number(inv.total) || 0) - paid);
};

export function totalsByCustomer(invoices: any[]): Map<string, CustomerTotals> {
  const acc = new Map<string, { bills: number; spent: number; due: number; last: number }>();
  for (const inv of invoices) {
    const id = idOf(inv.customer);
    if (!id) continue;
    const t = acc.get(id) ?? { bills: 0, spent: 0, due: 0, last: 0 };
    t.bills += 1;
    t.spent += Number(inv.total) || 0;
    t.due += billDue(inv);
    t.last = Math.max(t.last, timeOf(inv));
    acc.set(id, t);
  }
  const out = new Map<string, CustomerTotals>();
  for (const [id, t] of acc) {
    out.set(id, { bills: t.bills, spent: Math.round(t.spent), due: Math.round(t.due), lastVisit: t.last ? new Date(t.last).toISOString() : null });
  }
  return out;
}

export const NO_TOTALS: CustomerTotals = { bills: 0, spent: 0, due: 0, lastVisit: null };
