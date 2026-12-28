import { Coupon, ICoupon, CouponTarget } from '../models/Coupon.model';
import { Customer } from '../models/Customer.model';
import { Fragrance } from '../models/Fragrance.model';
import { Invoice } from '../models/Invoice.model';
import { InvoiceItem } from '../models/InvoiceItem.model';
import { isCatchAllFragrance } from './catchAllProducts';
import { kindGu, SIGN_GU, type Texts } from './texts';

/**
 * Follow-up coupons. The customer's last fragrance bill decides the offer; the code is locked to
 * that customer and can be used once. All the numbers live here.
 */
export const COUPON_RULES = {
  /** Share of today's price of the same size. */
  pct: 0.1,
  /** Amounts are rounded down to this. */
  roundTo: 10,
  /** Below this, no money off: a free 3 ml tester instead. */
  minAmount: 30,
  /** Never more than this off, however costly the bottle. */
  maxAmount: 150,
  validDays: 7,
};

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L
export const randomCode = (rand: () => number = Math.random) =>
  'AOH-' + Array.from({ length: 4 }, () => CODE_ALPHABET[Math.floor(rand() * CODE_ALPHABET.length)]).join('');
export const normalizeCode = (code: unknown) =>
  String(code ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/^AOH/, 'AOH-')
    .replace(/^([A-Z0-9]{4})$/, 'AOH-$1');

const idOf = (v: any): string => (v && typeof v === 'object' ? String(v._id ?? v.id) : String(v ?? ''));

/** Attar counted by the tola (12 ml); price is per 12 ml. Same rule as the counter apps. */
export const byTola = (f: any) => f?.type === 'attar' && (!f.unit || f.unit === 'tola');

/** Today's price for one unit of that option (per 12 ml for tola attar). */
export const priceOf = (f: any, grade?: string | null): number => {
  const v = grade ? (f?.variants ?? []).find((x: any) => x.label === grade) : null;
  return Number(v?.sellPrice ?? f?.sellPrice) || 0;
};

export const typeWord = (t?: string) => (t === 'body spray' ? 'body spray' : t || 'fragrance');

/** "Aura 80ml" / "Gulab Grade 1": the name plus the option, without repeating a size already in the name. */
export const productLabel = (f: any, grade?: string | null) => {
  const name = String(f?.name ?? 'Fragrance').trim();
  if (!grade || name.toLowerCase().includes(String(grade).toLowerCase())) return name;
  return `${name} ${grade}`;
};

/** Money off for a bottle of `base` rupees, or 0 when the offer should be a tester instead. */
export const amountFor = (base: number, r = COUPON_RULES) => {
  const raw = Math.floor((base * r.pct) / r.roundTo) * r.roundTo;
  const amt = Math.min(r.maxAmount, raw);
  return amt >= r.minAmount ? amt : 0;
};

export interface RefillOffer {
  kind: 'amount' | 'tester';
  amount: number;
  target: CouponTarget;
  productName: string;
  productType: string;
  sizeLabel: string;
  basePrice: number;
  label: string;
}

/**
 * The refill offer from the customer's last fragrance line: same product and option; attar by the
 * tola is always offered as a 12 ml bottle (a 3 or 6 ml buyer is nudged up to 12 ml).
 */
export function refillOffer(f: any, grade?: string | null): RefillOffer {
  const tola = byTola(f);
  const base = priceOf(f, grade);
  const amount = amountFor(base);
  const productName = productLabel(f, grade);
  const sizeLabel = tola ? '12 ml' : '';
  const what = `${productName}${sizeLabel ? ` ${sizeLabel}` : ''} ${typeWord(f?.type)}`.replace(/\s+/g, ' ').trim();
  return {
    kind: amount ? 'amount' : 'tester',
    amount,
    target: { fragranceId: idOf(f), grade: grade || null, minTola: tola ? 1 : null },
    productName,
    productType: f?.type ?? '',
    sizeLabel,
    basePrice: base,
    label: amount ? `₹${amount} off ${what}` : `Free 3 ml tester with ${what}`,
  };
}

const firstName = (name: string) => (String(name || '').trim().split(/\s+/)[0] || '').replace(/^./, (c) => c.toUpperCase());
const day = (d: Date) => d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
const rs = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const hello = (name: string) => `Namaste ${firstName(name) ? `${firstName(name)} ji` : 'ji'} 🙏`;
const SIGN = 'Attarwala Optical House, Dahod';

/** Short Hindi + English WhatsApp text: name and offer first, a date, one easy reply. */
export function refillMessage(name: string, o: RefillOffer, code: string, until: Date): string {
  const what = `${o.productName}${o.sizeLabel ? ` ${o.sizeLabel}` : ''} ${typeWord(o.productType)}`.replace(/\s+/g, ' ');
  const lines = [`${hello(name)} Aapka *${what}* khatam hone aaya ho to yeh offer aapke liye hai.`];
  if (o.kind === 'amount') lines.push(`Code *${code}* dikhaiye: ${rs(o.basePrice)} ki jagah ${rs(o.basePrice - o.amount)} lagenge.`);
  else lines.push(`Code *${code}* dikhaiye: ${what} ke saath 3 ml ka ek tester free.`);
  lines.push(`Offer ${day(until)} tak hai. "Haan" likh dijiye, hum pack karke rakh denge.`, SIGN);
  return lines.join('\n');
}

export function newArrivalMessage(name: string, tester: { name: string; type?: string }, code: string, until: Date): string {
  return [
    `${hello(name)} Dukaan par naya ${typeWord(tester.type)} aaya hai: *${tester.name}* 🌸`,
    `Code *${code}* dikhaiye: koi bhi 12 ml attar ya perfume lene par iska 3 ml tester free.`,
    `Offer ${day(until)} tak hai.`,
    SIGN,
  ].join('\n');
}

/** Bill lines as the coupon check sees them. */
export interface CouponLine {
  type?: string;
  fragrance?: any;
  fragranceGrade?: string | null;
  quantity: number;
  price: number;
}

/** Why the bill's lines don't fit the coupon's product and size, or null when they do. */
export function fitProblem(c: Pick<ICoupon, 'target' | 'kind' | 'amount'>, lines: CouponLine[]): string | null {
  const t = c.target || {};
  if (t.any) {
    const sum = lines.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.price) || 0), 0);
    if (t.minBill && sum < t.minBill) return `This offer needs a bill of ${rs(t.minBill)} or more.`;
    return sum < c.amount ? 'The bill is smaller than the offer.' : null;
  }
  const fits = lines.filter((l) => {
    if (l.type !== 'fragrance') return false;
    if (t.fragranceId && idOf(l.fragrance) !== String(t.fragranceId)) return false;
    if (t.grade && (l.fragranceGrade || null) !== t.grade) return false;
    const qty = Number(l.quantity) || 0;
    // Attar by the tola: at least a 12 ml bottle (1 tola).
    if (t.minTola && qty < t.minTola) return false;
    // Tester offers: any full size: a 12 ml attar (1 tola or more) or a whole bottle.
    if (!t.fragranceId && qty < 1) return false;
    return true;
  });
  if (!fits.length) return t.fragranceId ? 'The bill does not have the product and size this code is for.' : 'This code needs a 12 ml attar or a full perfume on the bill.';
  if (c.kind === 'amount' && fits.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.price) || 0), 0) < c.amount) {
    return 'The item is cheaper than the coupon.';
  }
  return null;
}

export function callOfferMessage(name: string, o: { amount: number; minBill?: number | null }, code: string, until: Date): string {
  return [
    `${hello(name)} Aapke liye *${rs(o.amount)} off* rakha hai.`,
    `Dukaan par code *${code}* dikhaiye. ${o.minBill ? `${rs(o.minBill)} ya usse zyada ke bill par milega` : 'Chashma, sunglass, attar ya perfume, kisi par bhi chalega'}.`,
    `Offer ${day(until)} tak hai.`,
    SIGN,
  ].join('\n');
}

/** The offer's message in every language, from what is saved on it. Works for offers made earlier too. */
export function couponTexts(c: Pick<ICoupon, 'customerName' | 'code' | 'expiresAt' | 'message' | 'kind' | 'amount' | 'target' | 'productName' | 'productType' | 'sizeLabel' | 'basePrice' | 'testerName'>): Texts {
  const who = firstName(c.customerName === 'Customer' ? '' : c.customerName);
  const until = day(new Date(c.expiresAt));
  const en = (...lines: string[]) => [`Hello ${who ? `${who} ji` : 'ji'} 🙏 ${lines[0]}`, ...lines.slice(1), SIGN].join('\n');
  const gu = (...lines: string[]) => [`નમસ્તે ${who ? `${who} જી` : 'જી'} 🙏 ${lines[0]}`, ...lines.slice(1), SIGN_GU].join('\n');
  const minBill = c.target?.minBill;

  if (c.target?.any)
    return {
      hi: c.message,
      en: en(`We have kept *${rs(c.amount)} off* for you.`, `Show the code *${c.code}* at the shop. ${minBill ? `It works on a bill of ${rs(minBill)} or more` : 'It works on glasses, sunglasses, attar or perfume'}.`, `The offer is open until ${until}.`),
      gu: gu(`તમારા માટે *${rs(c.amount)} ની છૂટ* રાખી છે.`, `દુકાને કોડ *${c.code}* બતાવજો. ${minBill ? `${rs(minBill)} કે તેથી વધુના બિલ પર મળશે` : 'ચશ્મા, સનગ્લાસ, અત્તર કે પરફ્યુમ, કોઈ પણ વસ્તુ પર ચાલશે'}.`, `ઓફર ${until} સુધી છે.`),
    };
  if (c.testerName)
    return {
      hi: c.message,
      en: en(`New ${typeWord(c.productType)} has come to the shop: *${c.testerName}* 🌸`, `Show the code *${c.code}*: buy any 12 ml attar or a perfume and get its 3 ml tester free.`, `The offer is open until ${until}.`),
      gu: gu(`દુકાનમાં નવું ${kindGu(typeWord(c.productType))} આવ્યું છે: *${c.testerName}* 🌸`, `કોડ *${c.code}* બતાવજો: કોઈ પણ 12 ml અત્તર કે પરફ્યુમ લેશો તો આનું 3 ml ટેસ્ટર મફત.`, `ઓફર ${until} સુધી છે.`),
    };
  const what = `${c.productName ?? ''}${c.sizeLabel ? ` ${c.sizeLabel}` : ''} ${typeWord(c.productType)}`.replace(/\s+/g, ' ').trim();
  const now = Number(c.basePrice) || 0;
  return {
    hi: c.message,
    en: en(
      `If your *${what}* is about to finish, this offer is for you.`,
      c.kind === 'amount' ? `Show the code *${c.code}*: pay ${rs(now - c.amount)} instead of ${rs(now)}.` : `Show the code *${c.code}*: a 3 ml tester comes free with ${what}.`,
      `The offer is open until ${until}. Reply "yes" and we will keep it packed.`,
    ),
    gu: gu(
      `તમારું *${what}* પૂરું થવા આવ્યું હોય તો આ ઓફર તમારા માટે છે.`,
      c.kind === 'amount' ? `કોડ *${c.code}* બતાવજો: ${rs(now)} ની જગ્યાએ ${rs(now - c.amount)} લાગશે.` : `કોડ *${c.code}* બતાવજો: ${what} સાથે 3 ml નું એક ટેસ્ટર મફત.`,
      `ઓફર ${until} સુધી છે. "હા" લખી દેજો, અમે પેક કરીને રાખી મૂકીશું.`,
    ),
  };
}

/** An offer the owner gives on a call: his own amount and days, good on any item, for that customer only. */
export async function issueCallOffer(customerId: string, body: any): Promise<ICoupon> {
  const amount = Math.round(Number(body?.amount));
  const days = Math.round(Number(body?.days ?? 15));
  const minBill = body?.minBill ? Math.round(Number(body.minBill)) : null;
  if (!(amount >= 10 && amount <= 5000)) throw new CouponError(400, 'The offer must be ₹10 to ₹5,000.');
  if (!(days >= 1 && days <= 90)) throw new CouponError(400, 'The offer can last 1 to 90 days.');
  if (minBill !== null && !(minBill > amount)) throw new CouponError(400, 'The smallest bill must be more than the offer.');
  const customer: any = await Customer.findById(customerId).lean();
  if (!customer) throw new CouponError(404, 'Customer not found.');
  const open = await activeCoupons(customerId);
  if (open.length) throw new CouponError(409, `They already have ${open[0].code}: ${open[0].label}, until ${day(new Date(open[0].expiresAt))}.`);

  const issuedAt = new Date();
  const expiresAt = new Date(issuedAt.getTime() + days * 86_400_000);
  expiresAt.setUTCHours(18, 29, 59, 999); // end of that day, India time
  let code = randomCode();
  for (let i = 0; i < 5 && (await Coupon.findById(code).lean()); i++) code = randomCode();
  const name = customer.name || 'Customer';
  return (await Coupon.create({
    _id: code, code, customer: customerId, customerName: name, phone: customer.mobileNumber || '', recallType: 'call_offer', kind: 'amount', amount,
    label: `${rs(amount)} off${minBill ? ` on ${rs(minBill)} or more` : ''}`,
    target: { any: true, minBill }, message: callOfferMessage(name, { amount, minBill }, code, expiresAt), issuedAt, expiresAt, status: 'issued',
  } as any)) as any;
}

/** Why the coupon cannot be used on this bill, or null when it can. */
export function couponProblem(
  c: Pick<ICoupon, 'status' | 'expiresAt' | 'customer' | 'target' | 'kind' | 'amount' | 'redeemedInvoiceNumber'>,
  customerId: string | null | undefined,
  lines: CouponLine[],
  now = new Date(),
): string | null {
  if (c.status === 'redeemed') return `This code was already used${c.redeemedInvoiceNumber ? ` on ${c.redeemedInvoiceNumber}` : ''}.`;
  if (c.status === 'cancelled') return 'This code was cancelled.';
  if (new Date(c.expiresAt).getTime() < now.getTime()) return `This code expired on ${day(new Date(c.expiresAt))}.`;
  if (!customerId || String(c.customer) !== String(customerId)) return 'This code belongs to another customer. Pick the customer it was sent to.';
  return fitProblem(c, lines);
}

/** Fields that put a used coupon back to waiting (bill deleted, or its item removed). */
export const RELEASE_COUPON = { status: 'issued', redeemedInvoice: null, redeemedInvoiceNumber: null, redeemedAt: null, redeemedBy: null };

/** The customer's last real fragrance line (newest bill first), with its product. */
async function lastFragranceLine(customerId: string): Promise<{ f: any; grade: string | null } | null> {
  const bills = await Invoice.find({ customer: customerId }).sort({ billDate: -1 }).limit(8).lean();
  for (const bill of bills as any[]) {
    const ids = (bill.items ?? []).map(idOf);
    if (!ids.length) continue;
    const lines = (await InvoiceItem.find({ _id: { $in: ids } }).lean()) as any[];
    for (const l of lines) {
      if (l.type !== 'fragrance' || !l.fragrance) continue;
      const f: any = await Fragrance.findById(idOf(l.fragrance)).lean();
      if (!f || isCatchAllFragrance(f) || f.type === 'packaging') continue;
      return { f, grade: l.fragranceGrade || null };
    }
  }
  return null;
}

const inStock = (f: any) => (Number(f.stock) || 0) > 0 || (f.variants || []).some((v: any) => (Number(v.stock) || 0) > 0);

/** A new arrival of the type the customer buys (attar for attar buyers, perfume for perfume buyers). */
async function pickTester(type: string, excludeId: string, wantedId?: string): Promise<any | null> {
  if (wantedId) {
    const f: any = await Fragrance.findById(wantedId).lean();
    if (f && f.type === type && inStock(f) && !isCatchAllFragrance(f)) return f;
  }
  const all = (await Fragrance.find({ type }).lean()) as any[];
  return (
    all
      .filter((f) => idOf(f) !== excludeId && inStock(f) && !isCatchAllFragrance(f) && f.channels?.retail !== false && !f.isArchived)
      .sort((a, b) => new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime())[0] ?? null
  );
}

export class CouponError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** A code still waiting to be used (not redeemed, not cancelled, not expired). */
export const isActive = (c: ICoupon, now = new Date()) => c.status === 'issued' && new Date(c.expiresAt).getTime() >= now.getTime();

export async function activeCoupons(customerId: string): Promise<ICoupon[]> {
  const list = (await Coupon.find({ customer: customerId }).lean()) as ICoupon[];
  return list.filter((c) => isActive(c)).sort((a, b) => new Date(b.issuedAt).getTime() - new Date(a.issuedAt).getTime());
}

/**
 * Makes (or returns the still-active) coupon for a fragrance follow-up. `kind` "refill" offers the
 * same product again; "new" offers a tester of a new arrival of the same type.
 */
export async function issueCoupon(customerId: string, kind: 'refill' | 'new', recallType: string, wantedTesterId?: string): Promise<ICoupon> {
  const customer: any = await Customer.findById(customerId).lean();
  if (!customer) throw new CouponError(404, 'Customer not found.');

  // One open offer per customer: sending again reuses it instead of stacking offers.
  const open = await activeCoupons(customerId);
  if (open.length) return open[0];

  const last = await lastFragranceLine(customerId);
  if (!last) throw new CouponError(400, 'This customer has no fragrance bill to base an offer on.');

  const issuedAt = new Date();
  const expiresAt = new Date(issuedAt.getTime() + COUPON_RULES.validDays * 86_400_000);
  // End of that day, India time.
  expiresAt.setUTCHours(18, 29, 59, 999);

  let code = randomCode();
  for (let i = 0; i < 5 && (await Coupon.findById(code).lean()); i++) code = randomCode();

  const name = customer.name || 'Customer';
  let doc: Omit<ICoupon, keyof import('../lib/firestoreModel').BaseDoc>;
  if (kind === 'refill') {
    const o = refillOffer(last.f, last.grade);
    doc = {
      code,
      customer: customerId,
      customerName: name,
      phone: customer.mobileNumber || '',
      recallType,
      kind: o.kind,
      amount: o.amount,
      label: o.label,
      target: o.target,
      productName: o.productName,
      productType: o.productType,
      sizeLabel: o.sizeLabel,
      basePrice: o.basePrice,
      message: refillMessage(name, o, code, expiresAt),
      issuedAt,
      expiresAt,
      status: 'issued',
    } as any;
  } else {
    const tester = await pickTester(last.f.type, idOf(last.f), wantedTesterId);
    if (!tester) throw new CouponError(400, `No new ${typeWord(last.f.type)} in stock to offer as a tester.`);
    const testerName = productLabel(tester);
    doc = {
      code,
      customer: customerId,
      customerName: name,
      phone: customer.mobileNumber || '',
      recallType,
      kind: 'tester',
      amount: 0,
      label: `Free 3 ml tester of ${testerName} with a 12 ml attar or full perfume`,
      target: { fragranceId: null, grade: null, minTola: null },
      productName: testerName,
      productType: tester.type,
      testerName,
      message: newArrivalMessage(name, { name: testerName, type: tester.type }, code, expiresAt),
      issuedAt,
      expiresAt,
      status: 'issued',
    } as any;
  }
  return (await Coupon.create({ ...doc, _id: code } as any)) as any;
}
