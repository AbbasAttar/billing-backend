import { runModelTransaction } from '../lib/firestoreModel';
import { LensProduct, type ILensProduct, type PricePair, type ProductRow } from '../models/LensCatalog.model';
import { LensPriceBefore, LensPriceRaise, type ILensPriceRaise } from '../models/LensPriceRaise.model';

/** Raising the whole lens price list by a percent, now or from a day, with undo. */

const bad = (message: string, statusCode = 400) => Object.assign(new Error(message), { statusCode });
export const ROUND_TO = [1, 5, 10, 50, 100];

/** Today in India, yyyy-mm-dd. */
export const indiaDay = (now = new Date()) => new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);

/** A raise never lowers a price through rounding, and a cut never raises it. */
export function raised(price: number, percent: number, roundTo: number): number {
  if (!(price > 0) || !percent) return price;
  const next = Math.round((price * (1 + percent / 100)) / roundTo) * roundTo;
  return percent > 0 ? Math.max(price, next) : Math.min(price, Math.max(roundTo, next));
}

type Rule = Pick<ILensPriceRaise, 'percent' | 'roundTo' | 'withCost' | 'company' | 'lensType'>;

export function raisedRows(rows: ProductRow[], rule: Rule): ProductRow[] {
  const pair = (p: PricePair): PricePair => ({
    ...p,
    srp: raised(p.srp, rule.percent, rule.roundTo),
    cost: rule.withCost && p.cost > 0 ? Math.round(p.cost * (1 + rule.percent / 100)) : p.cost,
  });
  const map = (m: Record<string, PricePair>) => Object.fromEntries(Object.entries(m ?? {}).map(([k, p]) => [k, pair(p)]));
  return rows.map((r) => ({
    ...r,
    prices: map(r.prices),
    ...(r.colorPrices ? { colorPrices: Object.fromEntries(Object.entries(r.colorPrices).map(([c, m]) => [c, map(m)])) } : {}),
  }));
}

export const covers = (p: Pick<ILensProduct, 'company' | 'lensType'>, r: Rule) => (!r.company || p.company === r.company) && (!r.lensType || p.lensType === r.lensType);

function readRule(b: any): Rule & { from: string } {
  const percent = Number(b?.percent);
  if (!Number.isFinite(percent) || percent === 0 || percent < -50 || percent > 100) throw bad('The percent must be between -50 and 100.');
  const roundTo = Number(b?.roundTo ?? 10);
  if (!ROUND_TO.includes(roundTo)) throw bad('Round to 1, 5, 10, 50 or 100.');
  const from = String(b?.from ?? indiaDay());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || Number.isNaN(Date.parse(from))) throw bad('Pick the start date.');
  return { percent: Math.round(percent * 100) / 100, roundTo, company: b?.company || null, lensType: b?.lensType || null, withCost: !!b?.withCost, from };
}

/** Changes every product it covers. Each product is its own transaction and remembers the raise, so a stopped run carries on safely. */
export async function applyRaise(id: string): Promise<number> {
  const raise: any = await LensPriceRaise.findById(id).lean();
  if (!raise || raise.state !== 'waiting') return 0;
  const products: any[] = (await LensProduct.find().lean()).filter((p: any) => covers(p, raise));
  let done = 0;
  for (const p of products) {
    const pid = String(p._id);
    done += await runModelTransaction(async (t) => {
      const [now, saved, still] = [await t.get<any>(LensProduct as any, pid), await t.get<any>(LensPriceBefore as any, `${id}_${pid}`), await t.get<any>(LensPriceRaise as any, id)];
      if (!now || still?.state !== 'waiting') return 0;
      if (saved) return 1; // an earlier run changed this one
      const after = raisedRows(now.rows ?? [], raise);
      await t.create(LensPriceBefore as any, { raise: id, product: pid, before: now.rows ?? [], after }, `${id}_${pid}`);
      await t.replace(LensProduct as any, pid, { ...now, rows: after });
      return 1;
    });
  }
  await LensPriceRaise.findByIdAndUpdate(id, { $set: { state: 'done', appliedAt: new Date(), products: done } });
  return done;
}

/** Raises whose day has come. Returns true when prices changed. */
export async function applyDueRaises(now = new Date()): Promise<boolean> {
  const waiting: any[] = await LensPriceRaise.find({ state: 'waiting' }).lean();
  const due = waiting.filter((r) => r.from <= indiaDay(now)).sort((a, b) => a.from.localeCompare(b.from) || +new Date(a.createdAt) - +new Date(b.createdAt));
  for (const r of due) await applyRaise(String(r._id));
  return due.length > 0;
}

export async function addRaise(body: any, by?: string) {
  const rule = readRule(body);
  if (rule.from < indiaDay()) throw bad('The start date is over. Pick today or later.');
  const products = (await LensProduct.find().lean()).filter((p: any) => covers(p, rule));
  if (!products.length) throw bad('No lens matches that.');
  const saved: any = await LensPriceRaise.create({ ...rule, state: 'waiting', by: by ?? null, appliedAt: null, products: products.length } as any);
  const id = String(saved._id ?? saved.id);
  if (rule.from <= indiaDay()) await applyRaise(id);
  return LensPriceRaise.findById(id).lean();
}

export const listRaises = async () => (await LensPriceRaise.find({}).lean()).sort((a: any, b: any) => +new Date(b.createdAt) - +new Date(a.createdAt)).slice(0, 30);

/** Stops one that has not started, or puts the old prices back. A price changed by hand since then is left alone. */
export async function takeBackRaise(id: string) {
  const raise: any = await LensPriceRaise.findById(id).lean();
  if (!raise) throw bad('Not found.', 404);
  if (raise.state === 'waiting') {
    await LensPriceRaise.findByIdAndUpdate(id, { $set: { state: 'cancelled' } });
    return { restored: 0, kept: 0 };
  }
  if (raise.state !== 'done') throw bad('It was already taken back.', 409);
  const later = (await LensPriceRaise.find({ state: 'done' }).lean()).some((r: any) => String(r._id) !== id && +new Date(r.appliedAt) > +new Date(raise.appliedAt));
  if (later) throw bad('Take back the newer price change first.', 409);
  let restored = 0;
  let kept = 0;
  for (const b of (await LensPriceBefore.find({ raise: id }).lean()) as any[]) {
    const ok = await runModelTransaction(async (t) => {
      const now = await t.get<any>(LensProduct as any, b.product);
      if (!now) return false;
      if (sameJson(now.rows, b.before)) return true;
      if (!sameJson(now.rows, b.after)) return false;
      await t.replace(LensProduct as any, b.product, { ...now, rows: b.before });
      return true;
    });
    if (ok) restored++;
    else kept++;
  }
  await LensPriceRaise.findByIdAndUpdate(id, { $set: { state: 'undone' } });
  return { restored, kept };
}

/** Same values whatever order Firestore gives the keys in. */
function sameJson(a: unknown, b: unknown): boolean {
  const norm = (v: any): any => (Array.isArray(v) ? v.map(norm) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, norm(v[k])])) : v);
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}
