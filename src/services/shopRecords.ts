import { runModelTransaction } from '../lib/firestoreModel';
import { DayClose } from '../models/DayClose.model';
import { StockCount } from '../models/StockCount.model';

/** Shop records that used to live only in the laptop's browser: the daily cash count and the shelf count. */

const bad = (message: string) => Object.assign(new Error(message), { status: 400 });
const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const amount = (v: unknown, name: string) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw bad(`${name} must be a number.`);
  return v;
};

export async function listDayCloses(limit = 60) {
  const rows: any[] = await DayClose.find({}).sort({ day: -1 }).limit(Math.min(Math.max(limit, 1), 400)).lean();
  return rows;
}

/** Saves the count of one day. `onlyIfNew` is for moving a laptop's old counts up without overwriting. */
export async function saveDayClose(day: unknown, body: any, by?: string) {
  if (!isDay(day)) throw bad('Day must look like 2026-12-22.');
  const at = body?.closedAt ? new Date(body.closedAt) : new Date();
  const data = {
    day,
    counted: amount(body?.counted, 'Counted cash'),
    // Payouts can exceed the cash that came in, so this one may be below zero.
    expected: Number.isFinite(body?.expected) ? Number(body.expected) : 0,
    leave: amount(body?.leave, 'Cash left'),
    reason: String(body?.reason ?? '').trim().slice(0, 300) || null,
    closedAt: Number.isNaN(at.getTime()) ? new Date() : at,
    closedBy: by ?? null,
  };
  if (data.leave > data.counted) throw bad('You cannot leave more than you counted.');
  return runModelTransaction(async (t) => {
    const old: any = await t.get(DayClose as any, day);
    if (old && body?.onlyIfNew) return old;
    await t.replace(DayClose as any, day, { ...data, createdAt: old?.createdAt ?? new Date() });
    return { ...data, _id: day };
  });
}

export const COUNT_KINDS = ['frames', 'fragrance', 'wholesale'] as const;
const MAX_ENTRIES = 5000;

const readKind = (v: unknown) => {
  if (!COUNT_KINDS.includes(v as any)) throw bad('Unknown stock kind.');
  return v as (typeof COUNT_KINDS)[number];
};
const toMap = (entries: unknown) =>
  new Map((Array.isArray(entries) ? entries : []).filter((e: any) => e && typeof e.id === 'string').map((e: any) => [e.id, Number(e.n) || 0] as [string, number]));

export async function getStockCounts() {
  const out: Record<string, Record<string, number>> = {};
  await Promise.all(COUNT_KINDS.map(async (k) => {
    const doc: any = await StockCount.findById(k).lean();
    out[k] = Object.fromEntries(toMap(doc?.entries));
  }));
  return out;
}

/** Merges the changed counts in, so two laptops counting different shelves do not undo each other. */
export async function changeStockCount(kindIn: unknown, body: any) {
  const kind = readKind(kindIn);
  const set = body?.set && typeof body.set === 'object' ? Object.entries(body.set) : [];
  if (set.some(([id, n]) => !id || id.length > 200 || !Number.isInteger(n) || (n as number) < 0)) throw bad('Counts must be whole numbers.');
  return runModelTransaction(async (t) => {
    const old: any = await t.get(StockCount as any, kind);
    const counts = body?.clear ? new Map<string, number>() : toMap(old?.entries);
    for (const [id, n] of set) counts.set(id, n as number);
    if (counts.size > MAX_ENTRIES) throw bad('Too many items in one count.');
    await t.replace(StockCount as any, kind, {
      kind,
      entries: [...counts].map(([id, n]) => ({ id, n })),
      startedAt: counts.size === 0 ? null : (body?.clear ? null : old?.startedAt) ?? new Date(),
      createdAt: old?.createdAt ?? new Date(),
    });
    return Object.fromEntries(counts);
  });
}
