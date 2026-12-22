import { runModelTransaction } from '../lib/firestoreModel';
import { Fragrance } from '../models/Fragrance.model';
import { Frame } from '../models/Frame.model';
import { StockCount } from '../models/StockCount.model';
import { StockFix, type StockFixLine } from '../models/StockFix.model';
import { COUNT_KINDS } from './shopRecords';
import { entryKey, fragranceUpdateFor, parseEntryKey, wholesaleEntries } from './wholesaleCatalog';

/** Sets stock to what was counted on the shelf, a few items at a time, and keeps a record of each change. */

const bad = (message: string) => Object.assign(new Error(message), { status: 400 });
type Kind = (typeof COUNT_KINDS)[number];

export interface CountedItem {
  id: string;
  /** What was counted. */
  n: number;
  /** What the system said when the person pressed the button. */
  was: number;
}
export interface SkippedItem {
  id: string;
  name: string;
  why: 'changed' | 'colours' | 'gone';
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const pieces = (n: unknown) => Math.max(0, Number(n) || 0);

/** Frame stock is the colours' total when it has colours, as on every stock screen. */
export function frameChange(f: any, n: number): { was: number; set: Record<string, unknown> | null } {
  const colours: any[] = f.web?.frameVariants ?? [];
  if (!colours.length) return { was: pieces(f.stock), set: { stock: n } };
  const was = colours.reduce((t, v) => t + pieces(v.stock), 0);
  // With several colours only "none left" is certain; which colour is missing has to be said on its page.
  if (colours.length > 1 && n !== 0) return { was, set: null };
  return { was, set: { stock: n, web: { ...f.web, frameVariants: colours.map((v) => ({ ...v, stock: n })) } } };
}

/** Fragrance count ids are "<id>" or "<id>:<size>". Works on `f` as already changed by earlier lines. */
export function fragranceChange(f: any, label: string | null, n: number): { was: number; set: Record<string, unknown> } | null {
  if (!label) return f.variants?.length ? null : { was: pieces(f.stock), set: { stock: n } };
  const i = (f.variants ?? []).findIndex((v: any) => v.label === label);
  if (i < 0) return null;
  const variants = f.variants.map((v: any, k: number) => (k === i ? { ...v, stock: n } : { ...v }));
  return { was: pieces(f.variants[i].stock), set: { variants, stock: round2(variants.reduce((s: number, v: any) => s + (v.stock || 0), 0)) } };
}

const splitId = (kind: Kind, id: string): [string, string | null] => {
  if (kind === 'frames') return [id, null];
  if (kind === 'wholesale') {
    const k = parseEntryKey(id);
    return [k.fragranceId, k.optionLabel];
  }
  const at = id.indexOf(':');
  return at < 0 ? [id, null] : [id.slice(0, at), id.slice(at + 1)];
};

const nameOf = (kind: Kind, doc: any, label: string | null) => [kind === 'frames' ? doc.houseName || doc.name : doc.name, label].filter(Boolean).join(', ') || 'No name';

/** Applies one batch in one transaction: stock, the record, and the counts it used up. */
async function fixBatch(kind: Kind, items: CountedItem[], by: string | null) {
  return runModelTransaction(async (t) => {
    const model: any = kind === 'frames' ? Frame : Fragrance;
    const docs = await t.getMany<any>(model, items.map((i) => splitId(kind, i.id)[0]));
    const count: any = await t.get(StockCount as any, kind);
    const updates = new Map<string, Record<string, unknown>>();
    const lines: StockFixLine[] = [];
    const skipped: SkippedItem[] = [];
    const used = new Set<string>();

    for (const item of items) {
      const [docId, label] = splitId(kind, item.id);
      const stored = docs.get(docId);
      if (!stored) {
        skipped.push({ id: item.id, name: '', why: 'gone' });
        used.add(item.id);
        continue;
      }
      const doc = { ...stored, ...(updates.get(docId) ?? {}) };
      const name = nameOf(kind, doc, label);
      let was: number;
      let set: Record<string, unknown> | null;
      if (kind === 'frames') ({ was, set } = frameChange(doc, item.n));
      else if (kind === 'fragrance') {
        const c = fragranceChange(doc, label, item.n);
        if (!c) { skipped.push({ id: item.id, name, why: 'gone' }); continue; }
        ({ was, set } = c);
      } else {
        const entry = wholesaleEntries([doc]).find((e) => e._id === entryKey(docId, label));
        const u = entry && fragranceUpdateFor(doc, label, { stock: item.n });
        if (!entry || !u || 'error' in u) { skipped.push({ id: item.id, name, why: 'gone' }); continue; }
        was = Math.max(0, entry.stock);
        set = u as Record<string, unknown>;
      }
      // A bill or a delivery moved the stock since: writing the count now would undo it.
      if (was !== item.was) { skipped.push({ id: item.id, name, why: 'changed' }); continue; }
      if (!set) { skipped.push({ id: item.id, name, why: 'colours' }); continue; }
      used.add(item.id);
      if (was === item.n) continue;
      updates.set(docId, { ...(updates.get(docId) ?? {}), ...set });
      lines.push({ id: item.id, name, was, now: item.n });
    }

    for (const [id, set] of updates) await t.update(model, id, { $set: set }, docs.get(id) ?? null);
    if (lines.length) await t.create(StockFix as any, { kind, at: new Date(), by, lines });
    if (count && used.size) {
      const entries = (count.entries ?? []).filter((e: any) => !used.has(e.id));
      await t.replace(StockCount as any, kind, { kind, entries, startedAt: entries.length ? count.startedAt ?? null : null, createdAt: count.createdAt ?? new Date() });
    }
    return { lines, skipped };
  });
}

const BATCH = 60;

export async function applyStockCount(kindIn: unknown, body: any, by?: string) {
  if (!COUNT_KINDS.includes(kindIn as any)) throw bad('Unknown stock kind.');
  const kind = kindIn as Kind;
  const items: CountedItem[] = Array.isArray(body?.items) ? body.items : [];
  if (!items.length || items.length > 5000) throw bad('Send the counted items.');
  const ok = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  if (items.some((i) => !i || typeof i.id !== 'string' || !i.id || !ok(i.n) || !ok(i.was) || !Number.isInteger(i.n))) throw bad('Counts must be whole numbers.');
  if (new Set(items.map((i) => i.id)).size !== items.length) throw bad('An item is in the list twice.');
  // Sizes of one product sit together, so they land in one transaction.
  const sorted = [...items].sort((a, b) => a.id.localeCompare(b.id));
  const lines: StockFixLine[] = [];
  const skipped: SkippedItem[] = [];
  for (let i = 0; i < sorted.length; i += BATCH) {
    const r = await fixBatch(kind, sorted.slice(i, i + BATCH), by ?? null);
    lines.push(...r.lines);
    skipped.push(...r.skipped);
  }
  return { changed: lines, skipped };
}

export async function listStockFixes(limit = 30) {
  return StockFix.find({}).sort({ at: -1 }).limit(Math.min(Math.max(limit, 1), 100)).lean();
}
