import { Request, Response, NextFunction } from 'express';
import { isAdminRequest } from '../middleware/auth';
import type * as XlsxLib from 'xlsx';
import { Invoice, IPayment } from '../models/Invoice.model';
import { InvoiceItem } from '../models/InvoiceItem.model';
import { OpticalLens } from '../models/OpticalLens.model';
import { Prescription } from '../models/Prescription.model';
import { Customer } from '../models/Customer.model';
import { Frame } from '../models/Frame.model';
import { Fragrance } from '../models/Fragrance.model';
import { WholesaleItem } from '../models/WholesaleItem.model';
import { applyWsStock, resolveWsTarget, wholesaleReadIds } from '../services/wholesaleStock';
import { ContactLens } from '../models/ContactLens.model';
import { contactLensName, moveBoxes } from '../services/contactLensStock';
import { changePickup } from '../services/pickup';
import { applyRecipeStock, recipeFor, recipeIngredientIds } from '../services/recipeStock';
import { frameVariantName, moveFrameStock, moveOptionStock, productCost, restoreFrameLine } from '../services/invoiceLineProduct';
import { cleanFrameAttrs, learnFromSale, saleSnapshot } from '../services/frameAttributes';
import { SiteSetting } from '../models/SiteSetting.model';
import { financialYear, formatInvoiceNo } from '../utils/invoiceNumber';
import { InvoiceCounter } from '../models/InvoiceCounter.model';
import { LensStock } from '../models/LensStock.model';
import { ModelTx, runModelTransaction } from '../lib/firestoreModel';
import { Coupon } from '../models/Coupon.model';
import { couponProblem, fitProblem, normalizeCode, RELEASE_COUPON } from '../services/coupons';
import { PurchaseEntry } from '../models/PurchaseEntry.model';
import { createPendingPurchasesForInvoice, invalidateInvoiceLookupCache } from './purchaseEntry.controller';
import type { CreateInvoiceInput, CreateInvoiceItemInput, DemandLogInput } from '../types';
import { buildLensName, getLensShortNames } from '../services/lensShortNames';
import { LensStockMoves, LensStockShortError, bodyHasSource, lensNeeds, needsKey, sourceFields, sourceFromBody, sourceOfStored, type LensTake } from '../services/lensStockMoves';

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function isValidId(id: any): boolean {
  if (!id) return false;
  if (typeof id === 'string') return id.trim().length > 0 && id.trim() !== 'undefined' && id.trim() !== 'null';
  if (typeof id === 'object' && (id._id || id.id)) return true;
  return false;
}

// ── Populate helper ──────────────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const populateInvoice = (query: any) =>
  query
    .populate('customer')
    .populate({
      path: 'items',
      populate: [
        { path: 'frame' },
        { path: 'opticalLens' },
        { path: 'prescription' },
        { path: 'fragrance' },
      ],
    });

// ── Validation ───────────────────────────────────────────────────────────────

const validateAxis = (val?: number): boolean =>
  val === undefined || (val >= 0 && val <= 180);

function validateItems(items: CreateInvoiceItemInput[]): string | null {
  for (const [i, item] of items.entries()) {
    if (typeof item.quantity !== 'number' || item.quantity <= 0) {
      return `Item ${i + 1}: quantity must be a positive number.`;
    }
    if (typeof item.price !== 'number' || item.price < 0) {
      return `Item ${i + 1}: price must be a non-negative number.`;
    }
    if (item.type === 'contactLens' && !isValidId(item.contactLens) && !item.itemName?.trim()) {
      return `Item ${i + 1}: pick the contact lens.`;
    }
    if (item.type === 'opticalLens') {
      const hasLegacyEyeValues =
        item.spherical !== undefined && item.spherical !== null ||
        item.cylinder !== undefined && item.cylinder !== null ||
        item.axis !== undefined && item.axis !== null ||
        item.addition !== undefined && item.addition !== null;
      const hasSimplifiedPrescription =
        Boolean(item.prescription) ||
        Boolean(item.rightEyeNumber?.trim()) ||
        Boolean(item.leftEyeNumber?.trim()) ||
        Boolean(item.lensLabel?.trim()) ||
        Boolean(item.isSameNumber);

      if (hasLegacyEyeValues && item.eye !== 'left' && item.eye !== 'right') {
        return `Item ${i + 1}: optical lens item must declare eye as 'left' or 'right'.`;
      }
      if (!hasLegacyEyeValues && !hasSimplifiedPrescription && item.eye !== undefined && item.eye !== 'left' && item.eye !== 'right' && item.eye !== 'both') {
        return `Item ${i + 1}: optical lens item has an invalid eye value.`;
      }
      if (!validateAxis(item.axis ?? undefined)) {
        return `Item ${i + 1}: axis must be between 0 and 180.`;
      }
    }
  }
  return null;
}

// ── GET all invoices ─────────────────────────────────────────────────────────

export const getAllInvoices = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Bounded: this used to return every invoice. Use /invoices/merged/page for full history.
    const invoices = await populateInvoice(Invoice.find().sort({ billDate: -1 }).limit(100));
    res.json(invoices);
  } catch (error) {
    next(error);
  }
};

// ── GET by id ────────────────────────────────────────────────────────────────

export const getInvoiceById = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const invoice = await populateInvoice(Invoice.findById(req.params.id));
    if (!invoice) {
      res.status(404).json({ message: 'Invoice not found' });
      return;
    }
    res.json(invoice);
  } catch (error) {
    next(error);
  }
};

// ── GET by customer ──────────────────────────────────────────────────────────

export const getInvoicesByCustomer = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const invoices = await populateInvoice(
      Invoice.find({ customer: req.params.customerId }).sort({ billDate: -1, _id: -1 })
    );
    res.json(invoices);
  } catch (error) {
    next(error);
  }
};

// ── Transaction helpers ──────────────────────────────────────────────────────

/** A validation failure detected inside a transaction; aborts it and becomes an HTTP response. */
class InvoiceHttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function sendHttpError(error: unknown, res: Response): boolean {
  if (error instanceof InvoiceHttpError || error instanceof LensStockShortError) {
    res.status(error.status).json({ message: error.message });
    return true;
  }
  return false;
}

const idOf = (v: any): string => (v && typeof v === 'object' ? String(v._id ?? v.id) : String(v));

const sumSettled = (payments: IPayment[]) => payments.reduce((sum, p) => sum + p.amount + (p.writeoff ?? 0), 0);

/** Credit for items returned from earlier bills (exchange); comes off the total like a discount. */
const returnCreditOf = (invoice: any): number => Number(invoice.returnCredit) || 0;

/** An item from an earlier bill being returned on a new bill, validated before the transaction. */
interface ReturnPlan {
  itemId: string;
  invoiceId: string;
  invoiceNumber?: string;
  type?: string;
  label: string;
  quantity: number;
  amount: number;
  frameId?: string;
}


interface CatalogLensFilter {
  brand: string;
  name: string;
  category: any;
  index: any;
  coating: any;
  spherical: any;
  cylinder: any;
  addition: any;
}

/** Existing catalog lens matching brand/name (case-insensitive) and the exact spec, if any. */
async function findCatalogLens(filter: CatalogLensFilter) {
  return OpticalLens.findOne({
    brand: { $regex: new RegExp(`^${escapeRegExp(filter.brand)}$`, 'i') },
    name: { $regex: new RegExp(`^${escapeRegExp(filter.name)}$`, 'i') },
    category: filter.category,
    index: filter.index,
    coating: filter.coating,
    spherical: filter.spherical,
    cylinder: filter.cylinder,
    addition: filter.addition,
  } as any);
}

/**
 * Loads an invoice and its items inside a transaction, lets `mutate` change them, then writes the
 * invoice back with recalculated totals. Everything commits together or not at all.
 */
async function mutateInvoice(
  invoiceId: string,
  mutate: (invoice: any, items: Map<string, any>, t: ModelTx) => Promise<void> | void,
  opts: { loadItems?: boolean } = {},
): Promise<void> {
  await runModelTransaction(async (t) => {
    const invoice = await t.get<any>(Invoice, invoiceId);
    if (!invoice) throw new InvoiceHttpError(404, 'Invoice not found');
    invoice.payments = invoice.payments ?? [];
    invoice.items = (invoice.items ?? []).map(idOf);
    const items = opts.loadItems ? await t.getMany<any>(InvoiceItem, invoice.items) : new Map<string, any>();
    await mutate(invoice, items, t);
    await t.replace(Invoice, invoiceId, invoice);
  });
}

/** Recomputes subtotal/total, cost of goods and contribution from the invoice's items, and re-derives billClearDate. */
function recalcFromItems(invoice: any, items: Map<string, any>): void {
  let subtotal = 0;
  let totalCogs = 0;
  for (const id of invoice.items as string[]) {
    const item = items.get(id);
    if (!item) continue;
    subtotal += item.quantity * item.price;
    totalCogs += (typeof item.costPrice === 'number' ? item.costPrice : 0) * item.quantity;
  }
  invoice.subtotal = subtotal;
  invoice.total = Math.max(0, subtotal - (invoice.discount ?? 0) - returnCreditOf(invoice));
  invoice.totalCogs = Number(totalCogs.toFixed(2));
  const net = Math.max(0, Number((invoice.total - totalCogs - (invoice.packagingCost ?? 0) - (invoice.paymentProcessingFee ?? 0)).toFixed(2)));
  invoice.netContributionMargin = net;
  invoice.contributionMarginPct = invoice.total > 0 ? Number(((net / invoice.total) * 100).toFixed(2)) : 0;
  if (sumSettled(invoice.payments) >= invoice.total) invoice.billClearDate = new Date();
  else delete invoice.billClearDate;
}


async function respondWithInvoice(res: Response, invoiceId: string, status = 200) {
  const populated = await populateInvoice(Invoice.findById(invoiceId));
  res.status(status).json(populated);
}

// ── CREATE invoice (one transaction) ─────────────────────────────────────────

export const createInvoice = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body: CreateInvoiceInput = req.body;
    const { customer: customerIdRaw, customerName, customerMobile, customerAddress, items, discount = 0, billDate: billDateRaw } = body;

    // The screen names the bill, so sending it again (no answer, or no internet at first) never makes a second one.
    const wantedId = body.clientBillId;
    if (wantedId !== undefined && !(typeof wantedId === 'string' && /^bill-[A-Za-z0-9-]{16,60}$/.test(wantedId))) {
      res.status(400).json({ message: 'The bill id is not valid.' });
      return;
    }
    if (wantedId && (await Invoice.findById(wantedId).lean())) {
      await respondWithInvoice(res, wantedId, 200);
      return;
    }

    // ── 1. Validate the whole request before anything is written ──────────────
    if (!items || items.length === 0) {
      res.status(400).json({ message: 'At least one item is required.' });
      return;
    }
    const validationError = validateItems(items);
    if (validationError) {
      res.status(400).json({ message: validationError });
      return;
    }
    if (typeof discount !== 'number' || discount < 0) {
      res.status(400).json({ message: 'Discount must be a non-negative number.' });
      return;
    }

    let billDate: Date;
    if (billDateRaw) {
      billDate = new Date(billDateRaw);
      if (isNaN(billDate.getTime())) {
        res.status(400).json({ message: 'Invalid billDate. Must be a valid ISO date string.' });
        return;
      }
    } else {
      billDate = new Date();
    }

    const pickupChange = body.pickup ? changePickup(null, body.pickup) : null;
    if (pickupChange && 'error' in pickupChange) {
      res.status(400).json({ message: pickupChange.error });
      return;
    }

    const subtotal = items.reduce((sum, i) => sum + i.quantity * i.price, 0);
    if (discount > subtotal) {
      res.status(400).json({ message: 'Discount cannot be greater than the subtotal.' });
      return;
    }
    // A full discount (₹0 bill, e.g. frames for family) gives stock away, so only the owner may do it.
    if (subtotal > 0 && discount === subtotal && !isAdminRequest(req)) {
      res.status(403).json({ message: 'Only the owner can make a free (₹0) bill.' });
      return;
    }
    // ── Returns: items from earlier bills of this customer, credited against this bill ──
    const returnPlans: ReturnPlan[] = [];
    const returnInputs = Array.isArray(body.returns) ? body.returns : [];
    if (returnInputs.length > 0) {
      if (!isValidId(customerIdRaw)) {
        res.status(400).json({ message: 'Pick the existing customer to return an item from their earlier bill.' });
        return;
      }
      const wanted = new Map<string, number>();
      for (const r of returnInputs) {
        const qty = r.quantity ?? 1;
        if (!isValidId(r.invoiceItem) || !Number.isInteger(qty) || qty < 1) {
          res.status(400).json({ message: 'Each returned item needs a bill line and a whole quantity of 1 or more.' });
          return;
        }
        if (r.amount !== undefined && (typeof r.amount !== 'number' || r.amount < 0)) {
          res.status(400).json({ message: 'Return credit must be zero or more.' });
          return;
        }
        wanted.set(r.invoiceItem, (wanted.get(r.invoiceItem) ?? 0) + qty);
      }
      for (const r of returnInputs) {
        const line: any = await InvoiceItem.findById(r.invoiceItem);
        // Older bill lines carry no link to their bill, so the screen sends the bill it was picked from.
        const linked = line?.invoice ?? line?.invoiceId;
        const origId = isValidId(r.invoice) ? String(r.invoice) : linked ? idOf(linked) : '';
        const orig: any = origId ? await Invoice.findById(origId) : null;
        const onBill = !!orig && (orig.items ?? []).map(idOf).includes(String(r.invoiceItem));
        if (!line || !orig || !onBill) {
          res.status(404).json({ message: "The returned item's earlier bill was not found." });
          return;
        }
        if (idOf(orig.customer) !== String(customerIdRaw)) {
          res.status(400).json({ message: `Bill #${orig.invoiceNumber ?? ''} belongs to another customer.` });
          return;
        }
        const left = (line.quantity || 0) - (line.returnedQty || 0);
        if (wanted.get(r.invoiceItem)! > left) {
          res.status(400).json({ message: `Only ${Math.max(0, left)} piece(s) of that line on bill #${orig.invoiceNumber ?? ''} can still be returned.` });
          return;
        }
        const qty = r.quantity ?? 1;
        // Credit up to the line's billed price; the old bill's discount is not taken off (staff can lower it).
        const maxAmount = Number((line.price * qty).toFixed(2));
        const amount = r.amount ?? maxAmount;
        if (amount > maxAmount + 0.01) {
          res.status(400).json({ message: `Return credit can be at most ₹${maxAmount.toLocaleString('en-IN')} (its billed price).` });
          return;
        }
        const plan: ReturnPlan = {
          itemId: r.invoiceItem,
          invoiceId: origId,
          invoiceNumber: orig.invoiceNumber,
          type: line.type,
          label: r.label?.trim() || line.itemName || line.lensLabel || line.frameVariantLabel || line.type || 'Item',
          quantity: qty,
          amount,
        };
        if (line.frame) plan.frameId = idOf(line.frame);
        returnPlans.push(plan);
      }
    }
    const returnCredit = Number(returnPlans.reduce((sum, p) => sum + p.amount, 0).toFixed(2));
    const total = Number((subtotal - discount - returnCredit).toFixed(2));
    if (total < 0) {
      res.status(400).json({
        message: `Return credit (₹${returnCredit.toLocaleString('en-IN')}) is more than this bill. Lower the credit or add the new item.`,
      });
      return;
    }

    const { initialPayment, initialPayments: initialPaymentsInput } = body;
    const initialPayments: Array<{ date: Date; amount: number; method: 'cash' | 'online' }> = [];
    let billClearDate: Date | undefined;

    if (initialPaymentsInput && initialPaymentsInput.length > 0) {
      let upfrontTotal = 0;
      for (const payment of initialPaymentsInput) {
        if (typeof payment.amount !== 'number' || payment.amount <= 0) {
          res.status(400).json({ message: 'Each initial payment must have a positive amount.' });
          return;
        }
        if (!payment.method || !['cash', 'online'].includes(payment.method)) {
          res.status(400).json({ message: "Each initial payment must include method 'cash' or 'online'." });
          return;
        }
        const paymentDate = payment.date ? new Date(payment.date) : billDate;
        if (Number.isNaN(paymentDate.getTime())) {
          res.status(400).json({ message: 'Each initial payment date must be valid.' });
          return;
        }
        initialPayments.push({ date: paymentDate, amount: payment.amount, method: payment.method });
        upfrontTotal += payment.amount;
      }
      if (upfrontTotal > total) {
        res.status(400).json({ message: 'Initial payments cannot exceed invoice total.' });
        return;
      }
      if (upfrontTotal === total) billClearDate = billDate;
    } else if (initialPayment !== undefined && initialPayment !== 0) {
      if (typeof initialPayment !== 'number' || initialPayment <= 0) {
        res.status(400).json({ message: 'initialPayment must be a positive number.' });
        return;
      }
      if (initialPayment > total) {
        res.status(400).json({ message: 'Initial payment cannot exceed invoice total.' });
        return;
      }
      initialPayments.push({ date: billDate, amount: initialPayment, method: 'cash' });
      if (initialPayment === total) billClearDate = billDate;
    }
    if (total === 0) billClearDate = billDate; // nothing to collect on a free bill

    // ── 2. Lookups (reads only) ───────────────────────────────────────────────
    let existingCustomer: any = null;
    if (isValidId(customerIdRaw)) {
      existingCustomer = await Customer.findById(customerIdRaw);
      if (!existingCustomer) {
        res.status(404).json({ message: 'Customer not found.' });
        return;
      }
    } else if (body.matchMobile && /^\d{10}$/.test(customerMobile ?? '')) {
      // Written without internet: the customer may already be in the list.
      const same: any[] = await Customer.find({ mobileNumber: customerMobile }).lean();
      const name = (customerName ?? '').trim().toLowerCase();
      existingCustomer = same.find((c) => String(c.name ?? '').trim().toLowerCase() === name) ?? (same.length === 1 ? same[0] : null);
    }
    if (!existingCustomer && !customerName?.trim()) {
      res.status(400).json({ message: 'customerName is required when creating a new customer.' });
      return;
    }
    const resolvedCustomerName: string = existingCustomer ? existingCustomer.name : customerName!.trim();

    // Catalog lenses and referenced prescriptions are resolved before the transaction.
    const catalogLens = new Map<number, { existingId?: string; filter: CatalogLensFilter }>();
    const referencedRx = new Map<number, any>();
    const productIds = { frames: new Set<string>(), fragrances: new Set<string>(), wholesale: new Set<string>(), contacts: new Set<string>() };

    for (const [i, item] of items.entries()) {
      if (item.type === 'opticalLens') {
        if (isValidId(item.prescription)) {
          const rx = await Prescription.findById(item.prescription);
          if (rx) referencedRx.set(i, rx);
        }
        if (item.lensBrand?.trim() && item.lensName?.trim() && item.lensCategory) {
          const filter: CatalogLensFilter = {
            brand: item.lensBrand.trim(),
            name: item.lensName.trim(),
            category: item.lensCategory,
            index: item.lensIndex || null,
            coating: item.lensCoating || null,
            spherical: item.spherical === undefined ? null : item.spherical,
            cylinder: item.cylinder === undefined ? null : item.cylinder,
            addition: item.addition === undefined ? null : item.addition,
          };
          const found = await findCatalogLens(filter);
          catalogLens.set(i, { existingId: found ? idOf(found._id) : undefined, filter });
        }
      } else if (item.type === 'frame' && isValidId(item.frame)) {
        productIds.frames.add(idOf(item.frame));
      } else if (item.type === 'fragrance' && isValidId(item.fragrance)) {
        productIds.fragrances.add(idOf(item.fragrance));
      } else if (item.type === 'wholesale' && isValidId(item.wholesaleItem)) {
        productIds.wholesale.add(idOf(item.wholesaleItem));
      } else if (item.type === 'contactLens' && isValidId(item.contactLens)) {
        productIds.contacts.add(idOf(item.contactLens));
      }
    }

    for (const p of returnPlans) if (p.frameId) productIds.frames.add(p.frameId);

    const customerKey = existingCustomer ? idOf(existingCustomer._id) : null;
    const [financialSetting, priorInvoicesCount] = await Promise.all([
      SiteSetting.findOne({ key: 'retail_financial_settings' }).lean(),
      customerKey ? Invoice.countDocuments({ customer: customerKey }) : Promise.resolve(0),
    ]);
    const finConfig = financialSetting?.value
      ? { defaultCardSwipeFeePct: 0, defaultPackagingCost: 35, ...financialSetting.value }
      : { defaultCardSwipeFeePct: 0, defaultPackagingCost: 35 };

    const isNewCustomer = priorInvoicesCount === 0;
    const visitNumber = priorInvoicesCount + 1;
    const packagingCost = typeof body.packagingCost === 'number' ? body.packagingCost : finConfig.defaultPackagingCost;
    const onlinePaid = initialPayments.filter((p) => p.method === 'online').reduce((s, p) => s + p.amount, 0);
    const paymentProcessingFee =
      typeof body.paymentProcessingFee === 'number'
        ? body.paymentProcessingFee
        : Number((onlinePaid * (finConfig.defaultCardSwipeFeePct / 100)).toFixed(2));
    // Customer with earlier bills: always a repeat-customer invoice, whatever the counter picked.
    // First bill: a new lead; keep the source the counter picked (no guessing "walk-by").
    const acquisitionSource = isNewCustomer ? body.acquisitionSource || undefined : 'repeat';
    const fy = financialYear(billDate);

    // ── 3. One transaction: every write lands together or not at all ─────────
    let madeNow = true;
    const invoiceId = await runModelTransaction(async (t) => {
      // Reads first (Firestore requires all reads before writes).
      madeNow = !(wantedId && (await t.get<any>(Invoice, wantedId)));
      if (!madeNow) return wantedId!;
      const [counter] = await t.query<any>(InvoiceCounter, { year: fy }, 1);
      // Follow-up coupon: read and checked inside the transaction, so a code can only be used once.
      const couponCode = body.couponCode ? normalizeCode(body.couponCode) : null;
      const coupon = couponCode ? await t.get<any>(Coupon, couponCode) : null;
      if (couponCode) {
        if (!coupon) throw new InvoiceHttpError(400, `Coupon ${couponCode} not found. Check the code.`);
        const problem = couponProblem(coupon, isValidId(customerIdRaw) ? idOf(customerIdRaw) : null, items as any[]);
        if (problem) throw new InvoiceHttpError(400, problem);
        if (discount + 0.001 < coupon.amount) throw new InvoiceHttpError(400, `The discount must include the coupon's ₹${coupon.amount}.`);
      }
      const frames = await t.getMany<any>(Frame, [...productIds.frames]);
      const contacts = await t.getMany<any>(ContactLens, [...productIds.contacts]);
      // Wholesale lines point at the fragrance catalogue (or, on old bills, at an old wholesale item).
      const wsRead = wholesaleReadIds([...productIds.wholesale]);
      const wholesaleItems = await t.getMany<any>(WholesaleItem, wsRead.legacyIds);
      for (const old of wholesaleItems.values()) if (old?.migratedTo) wsRead.fragranceIds.add(String(old.migratedTo));
      const fragrances = await t.getMany<any>(Fragrance, [...new Set([...productIds.fragrances, ...wsRead.fragranceIds])]);
      // "Made from" ingredients of sold retail fragrances (read now: all reads come before writes).
      const recipeIds = recipeIngredientIds(
        (items as any[])
          .filter((it) => it.type === 'fragrance' && isValidId(it.fragrance))
          .map((it) => recipeFor(fragrances.get(idOf(it.fragrance)), it.fragranceGrade || it.fragranceVariantLabel)),
      ).filter((id) => !fragrances.has(id));
      if (recipeIds.length) for (const [id, doc] of await t.getMany<any>(Fragrance, recipeIds)) fragrances.set(id, doc);

      // Returned lines read again inside the transaction, so two bills cannot return the same piece.
      const returnLines = await t.getMany<any>(InvoiceItem, [...new Set(returnPlans.map((p) => p.itemId))]);
      const returnedNow = new Map<string, number>();
      for (const p of returnPlans) {
        const line = returnLines.get(p.itemId);
        const taken = (returnedNow.get(p.itemId) ?? 0) + p.quantity;
        if (!line || taken > (line.quantity || 0) - (line.returnedQty || 0)) {
          throw new InvoiceHttpError(409, 'That item was already returned on another bill. Refresh and try again.');
        }
        returnedNow.set(p.itemId, taken);
      }

      // Counter-stock lenses come off the shelf; each line remembers which rows it took (lensStockTaken).
      // Lenses ordered from the wholesaler, already ordered or sourced locally never touch lens stock.
      const lensMoves = new LensStockMoves(t);
      const counterLines = (items as any[])
        .map((it, i) => ({ it, i }))
        .filter(({ it }) => it.type === 'opticalLens' && sourceFromBody(it) === 'counter');
      await lensMoves.load(counterLines.map((x) => x.it), []);
      const lensTakenByIndex = new Map<number, LensTake[]>();
      for (const { it, i } of counterLines) lensTakenByIndex.set(i, lensMoves.take(it));

      // Writes.
      const seq = (counter?.lastSeq ?? 0) + 1;
      if (counter) await t.update(InvoiceCounter, counter.id, { lastSeq: seq }, counter);
      else await t.create(InvoiceCounter, { year: fy, lastSeq: seq });
      const invoiceNumber = formatInvoiceNo(seq, fy);

      let customerId = customerKey;
      if (!customerId) {
        const created = await t.create<any>(Customer, {
          name: customerName!.trim(),
          mobileNumber: customerMobile?.trim() || undefined,
          address: customerAddress?.trim() || undefined,
        });
        customerId = created.id as string;
      }

      // Prescriptions, catalog lenses and product price/stock updates.
      const resolved: any[] = [];
      const rxGroups = new Map<string, { userName: string; label: string; items: any[] }>();
      const frameUpdates = new Map<string, any>();
      const fragranceUpdates = new Map<string, any>();
      const wholesaleStock = new Map<string, number>();
      const contactStock = new Map<string, number>();

      // Returned frames go back on the shelf (before this bill's frames come off).
      for (const p of returnPlans) {
        if (p.frameId) restoreFrameLine({ ...returnLines.get(p.itemId), quantity: p.quantity }, frames.get(p.frameId), frameUpdates);
      }

      for (const [i, item] of (items as any[]).entries()) {
        const enhanced: any = { ...item };
        if (item.type === 'opticalLens') {
          let targetUserName = item.userName?.trim() || resolvedCustomerName;
          const rx = referencedRx.get(i);
          if (rx) {
            if (!item.userName?.trim() && rx.userName) targetUserName = rx.userName;
            if (!item.lensLabel?.trim()) enhanced.lensLabel = rx.label;
          } else if (!isValidId(item.prescription) && (item.rightSpherical !== undefined || item.leftSpherical !== undefined)) {
            const label = item.lensLabel?.trim() || item.lensType?.trim() || 'Prescription';
            const rxDoc = await t.create<any>(Prescription, {
              customer: customerId,
              label,
              userName: targetUserName,
              rightSpherical: item.rightSpherical ?? undefined,
              rightCylinder: item.rightCylinder ?? undefined,
              rightAxis: item.rightAxis ?? undefined,
              rightAddition: item.rightAddition ?? undefined,
              leftSpherical: item.leftSpherical ?? undefined,
              leftCylinder: item.leftCylinder ?? undefined,
              leftAxis: item.leftAxis ?? undefined,
              leftAddition: item.leftAddition ?? undefined,
            });
            enhanced._resolvedPrescription = rxDoc.id;
            enhanced.lensLabel = label;
          } else if (!isValidId(item.prescription) && (item.lensLabel?.trim() || item.spherical !== null)) {
            const label = item.lensLabel?.trim() || 'Prescription';
            const key = `${targetUserName}|${label}`;
            if (!rxGroups.has(key)) rxGroups.set(key, { userName: targetUserName, label, items: [] });
            rxGroups.get(key)!.items.push(enhanced);
          }

          const lens = catalogLens.get(i);
          if (lens) {
            if (lens.existingId) {
              await t.update(OpticalLens, lens.existingId, { sellPrice: item.price }, null);
              enhanced._resolvedOpticalLens = lens.existingId;
            } else {
              const created = await t.create<any>(OpticalLens, { ...lens.filter, sellPrice: item.price });
              enhanced._resolvedOpticalLens = created.id;
            }
          }
          enhanced.userName = targetUserName;
        } else if (item.type === 'frame' && isValidId(item.frame)) {
          const id = idOf(item.frame);
          const frame = frames.get(id);
          frameUpdates.set(id, { ...(frameUpdates.get(id) ?? {}), sellPrice: item.price });
          // The pieces sold come off the frame's total stock and off the variant picked.
          if (frame) {
            moveFrameStock(id, frame, item.frameVariantLabel, -(item.quantity || 1), frameUpdates);
            enhanced._frameStockTaken = true;
          }
          // Log what was sold, and teach the frame record any model detail tagged at the counter.
          enhanced._frameAttrs = saleSnapshot(frame, item.frameVariantLabel, item.frameAttrs);
          Object.assign(frameUpdates.get(id)!, learnFromSale(frame, cleanFrameAttrs(item.frameAttrs)));
        } else if (item.type === 'fragrance' && isValidId(item.fragrance)) {
          const id = idOf(item.fragrance);
          const fragrance = fragrances.get(id);
          const update = fragranceUpdates.get(id) ?? { sellPrice: item.price };
          update.sellPrice = item.price;
          const grade = item.fragranceGrade || item.fragranceVariantLabel;
          const variants = update.variants ?? fragrance?.variants;
          if (grade && variants?.length) {
            const idx = variants.findIndex((v: any) => v.label === grade);
            if (idx >= 0) {
              const copy = variants.map((v: any) => ({ ...v }));
              copy[idx].stock = Math.max(0, (copy[idx].stock || 0) - (item.quantity || 1));
              update.variants = copy;
            }
          }
          fragranceUpdates.set(id, update);
          // Selling it also uses up its bulk oil / bottle when the product is set to.
          applyRecipeStock(recipeFor(fragrance, grade), item.quantity || 1, fragrances, fragranceUpdates);
        } else if (item.type === 'wholesale' && isValidId(item.wholesaleItem)) {
          const id = idOf(item.wholesaleItem);
          const target = resolveWsTarget(id, fragrances, wholesaleItems);
          if (target) {
            // Stock comes off the fragrance record; its retail price is not touched.
            const f = fragrances.get(target.fragranceId);
            const update = fragranceUpdates.get(target.fragranceId) ?? {};
            const out = applyWsStock(target, -(item.quantity || 1), f, update);
            fragranceUpdates.set(target.fragranceId, update);
            if (!item.itemName) enhanced.itemName = out.name;
            if (!item.unit) enhanced.unit = out.unit;
            if (!(typeof item.costPrice === 'number' && item.costPrice > 0) && out.unitCost !== null) enhanced.costPrice = out.unitCost;
          } else {
            const ws = wholesaleItems.get(id);
            if (ws) {
              const current = wholesaleStock.get(id) ?? (ws.stock || 0);
              wholesaleStock.set(id, Math.max(0, current - (item.quantity || 1)));
              if (!item.itemName) enhanced.itemName = ws.companyName ? `${ws.name} (${ws.companyName})` : ws.name;
              if (!item.unit) enhanced.unit = ws.unit;
            }
          }
        } else if (item.type === 'contactLens' && isValidId(item.contactLens)) {
          const id = idOf(item.contactLens);
          const lens = contacts.get(id);
          moveBoxes(id, lens, -(item.quantity || 1), contactStock);
          if (!item.itemName) enhanced.itemName = contactLensName(lens);
        }
        resolved.push(enhanced);
      }

      for (const group of rxGroups.values()) {
        const rxDoc: any = { customer: customerId, label: group.label, userName: group.userName };
        for (const i of group.items) {
          if (i.eye === 'right') {
            rxDoc.rightSpherical = i.spherical;
            rxDoc.rightCylinder = i.cylinder;
            rxDoc.rightAxis = i.axis;
            rxDoc.rightAddition = i.addition;
          } else if (i.eye === 'left') {
            rxDoc.leftSpherical = i.spherical;
            rxDoc.leftCylinder = i.cylinder;
            rxDoc.leftAxis = i.axis;
            rxDoc.leftAddition = i.addition;
          }
        }
        const created = await t.create<any>(Prescription, rxDoc);
        for (const i of group.items) i._resolvedPrescription = created.id;
      }

      for (const [id, update] of frameUpdates) await t.update(Frame, id, { $set: update }, frames.get(id) ?? null);
      for (const [id, update] of fragranceUpdates) await t.update(Fragrance, id, { $set: update }, fragrances.get(id) ?? null);
      for (const [id, stock] of wholesaleStock) await t.update(WholesaleItem, id, { stock }, wholesaleItems.get(id) ?? null);
      for (const [id, stock] of contactStock) await t.update(ContactLens, id, { stock }, contacts.get(id) ?? null);

      // Invoice items, already linked to the invoice being created.
      const invoiceDocId = wantedId ?? t.newId(Invoice);
      const itemIds: string[] = [];
      let totalCogs = 0;

      for (const [lineIndex, item] of resolved.entries()) {
        let costPrice = typeof item.costPrice === 'number' ? item.costPrice : 0;
        if (costPrice === 0) {
          if (item.type === 'frame' && item.frame) {
            costPrice = frames.get(idOf(item.frame))?.costPrice || 0;
          } else if (item.type === 'fragrance' && item.fragrance) {
            const frag = fragrances.get(idOf(item.fragrance));
            const grade = item.fragranceGrade || item.fragranceVariantLabel;
            const variant = grade && frag?.variants?.length ? frag.variants.find((v: any) => v.label === grade) : null;
            costPrice = variant?.costPrice || frag?.costPrice || 0;
          } else if (item.type === 'wholesale' && item.wholesaleItem) {
            costPrice = wholesaleItems.get(idOf(item.wholesaleItem))?.costPrice || 0;
          } else if (item.type === 'contactLens' && item.contactLens) {
            costPrice = contacts.get(idOf(item.contactLens))?.costPrice || 0;
          }
        }
        totalCogs += costPrice * item.quantity;

        const doc: any = {
          type: item.type,
          quantity: item.quantity,
          price: item.price,
          costPrice,
          invoice: invoiceDocId,
          invoiceId: invoiceDocId,
          invoiceNumber,
        };
        if (item.type === 'frame' && item.frame) {
          doc.frame = item.frame;
          if (item.frameVariantLabel) doc.frameVariantLabel = item.frameVariantLabel;
          if (item._frameAttrs && Object.keys(item._frameAttrs).length) doc.frameAttrs = item._frameAttrs;
          if (item._frameStockTaken) doc.frameStockTaken = true;
        }
        if (item.type === 'fragrance' && item.fragrance) {
          doc.fragrance = item.fragrance;
          const grade = item.fragranceGrade || item.fragranceVariantLabel;
          if (grade) doc.fragranceGrade = grade;
        }
        if (item.type === 'wholesale') {
          if (isValidId(item.wholesaleItem)) doc.wholesaleItem = idOf(item.wholesaleItem);
          doc.itemName = item.itemName?.trim() || 'Wholesale item';
          doc.unit = item.unit?.trim() || 'bottle';
        }
        if (item.type === 'contactLens') {
          if (isValidId(item.contactLens)) doc.contactLens = idOf(item.contactLens);
          doc.itemName = item.itemName?.trim() || 'Contact lens';
          doc.unit = item.unit?.trim() || 'box';
          if (item.contactPower?.trim()) doc.contactPower = item.contactPower.trim();
        }
        if (item.type === 'opticalLens') {
          doc.opticalLens = item._resolvedOpticalLens || item.opticalLens;
          doc.prescription = item._resolvedPrescription || item.prescription;
          doc.eye = item.eye;
          doc.userName = item.userName;
          doc.spherical = item.spherical;
          doc.cylinder = item.cylinder;
          doc.axis = item.axis;
          doc.addition = item.addition;
          doc.lensLabel = item.lensLabel;
          doc.lensBrand = item.lensBrand || null;
          doc.lensName = item.lensName || null;
          doc.lensCategory = item.lensCategory || null;
          doc.lensIndex = item.lensIndex || null;
          doc.lensCoating = item.lensCoating || null;
          doc.lensMaterial = item.lensMaterial || null;
          doc.lensColor = item.lensColor || null;
          doc.isCustomLens = item.isCustomLens || false;
          doc.rightEyeNumber = item.rightEyeNumber || null;
          doc.leftEyeNumber = item.leftEyeNumber || null;
          doc.lensCompany = item.lensCompany || null;
          doc.lensType = item.lensType || null;
          doc.isSameNumber = item.isSameNumber || false;
          doc.rightSpherical = item.rightSpherical ?? null;
          doc.rightCylinder = item.rightCylinder ?? null;
          doc.rightAxis = item.rightAxis ?? null;
          doc.rightAddition = item.rightAddition ?? null;
          doc.leftSpherical = item.leftSpherical ?? null;
          doc.leftCylinder = item.leftCylinder ?? null;
          doc.leftAxis = item.leftAxis ?? null;
          doc.leftAddition = item.leftAddition ?? null;

          const source = sourceFromBody(item);
          Object.assign(doc, sourceFields(source));
          if (source === 'ordered') {
            if (item.sentToWholesaler) doc.sentToWholesaler = true;
            if (item.labStatus) doc.labStatus = item.labStatus;
          }
          const taken = lensTakenByIndex.get(lineIndex);
          if (taken?.length) doc.lensStockTaken = taken;
          doc.requestedQty = item.requestedQty ?? item.quantity;
          doc.fulfilledQty = item.fulfilledQty ?? item.quantity;
        }
        const created = await t.create<any>(InvoiceItem, doc);
        itemIds.push(created.id);
      }

      // Returned pieces' cost comes back, so the two bills together show the margin of what was kept.
      for (const p of returnPlans) {
        const line = returnLines.get(p.itemId);
        totalCogs -= (typeof line?.costPrice === 'number' ? line.costPrice : 0) * p.quantity;
      }
      for (const [lineId, qty] of returnedNow) {
        const line = returnLines.get(lineId);
        await t.update(
          InvoiceItem,
          lineId,
          { returnedQty: (line.returnedQty || 0) + qty, returnedInInvoice: invoiceDocId, returnedAt: billDate },
          line,
        );
      }

      const netContributionMargin = Math.max(0, Number((total - totalCogs - packagingCost - paymentProcessingFee).toFixed(2)));
      await t.create(
        Invoice,
        {
          customer: customerId,
          items: itemIds,
          subtotal,
          discount,
          total,
          ...(coupon ? { coupon: { code: couponCode, amount: coupon.amount, label: coupon.label, kind: coupon.kind } } : {}),
          ...(returnPlans.length
            ? {
                returnCredit,
                returns: returnPlans.map((p) => ({
                  invoiceItem: p.itemId,
                  invoice: p.invoiceId,
                  invoiceNumber: p.invoiceNumber,
                  type: p.type,
                  label: p.label,
                  quantity: p.quantity,
                  amount: p.amount,
                })),
              }
            : {}),
          billDate,
          payments: initialPayments,
          invoiceNumber,
          acquisitionSource,
          totalCogs,
          packagingCost,
          paymentProcessingFee,
          netContributionMargin,
          contributionMarginPct: total > 0 ? Number(((netContributionMargin / total) * 100).toFixed(2)) : 0,
          isNewCustomer,
          visitNumber,
          ...(billClearDate ? { billClearDate } : {}),
          ...(pickupChange && 'pickup' in pickupChange ? { pickup: pickupChange.pickup } : {}),
        },
        invoiceDocId,
      );

      await lensMoves.write();

      if (coupon && couponCode) {
        await t.update(
          Coupon,
          couponCode,
          {
            status: 'redeemed',
            redeemedInvoice: invoiceDocId,
            redeemedInvoiceNumber: invoiceNumber ?? null,
            redeemedAt: new Date(),
            redeemedBy: (req as any).user?.email ?? null,
          },
          coupon,
        );
      }

      return invoiceDocId;
    });

    // ── 4. Follow-ups that may fail without affecting the bill ───────────────
    try {
      if (madeNow) await createPendingPurchasesForInvoice(invoiceId);
    } catch (purchaseErr) {
      console.warn('[createInvoice] Auto-create pending purchase error:', purchaseErr);
    }

    await respondWithInvoice(res, invoiceId, 201);
  } catch (error) {
    if (sendHttpError(error, res)) return;
    console.error('[createInvoice] failed; transaction rolled back, nothing was written:', error);
    next(error);
  }
};

// ── UPDATE invoice ───────────────────────────────────────────────────────────

const sameInstant = (a: unknown, b: unknown) => {
  const ta = new Date(a as string | Date).getTime();
  const tb = new Date(b as string | Date).getTime();
  return Number.isFinite(ta) && ta === tb;
};

/** True when `next` starts with every payment of `existing`, unchanged and in order. */
export function keepsExistingPayments(existing: IPayment[], next: IPayment[]): boolean {
  if (next.length < existing.length) return false;
  return existing.every((p, i) => {
    const q = next[i];
    return q.amount === p.amount && q.method === p.method && (q.writeoff ?? 0) === (p.writeoff ?? 0) && sameInstant(q.date, p.date);
  });
}

export const updateInvoice = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { discount, billDate, payments, packagingCost, acquisitionSource, customer } = req.body as {
      discount?: number;
      billDate?: string;
      payments?: Array<{ amount: number; method: 'cash' | 'online'; date?: string | Date; writeoff?: number }>;
      packagingCost?: number;
      acquisitionSource?: any;
      customer?: any;
    };

    let customerId: string | undefined;
    if (customer !== undefined && customer !== null) {
      const custId = typeof customer === 'object' ? (customer._id || customer.id) : customer;
      if (!isValidId(custId)) {
        res.status(400).json({ message: 'Invalid customer ID.' });
        return;
      }
      const existingCust = await Customer.findById(custId);
      if (!existingCust) {
        res.status(404).json({ message: 'Customer not found.' });
        return;
      }
      customerId = idOf(existingCust._id || existingCust.id);
    }

    await mutateInvoice(String(req.params.id), (invoice) => {
      if (customerId) invoice.customer = customerId;

      if (billDate !== undefined) {
        const d = new Date(billDate);
        if (isNaN(d.getTime())) throw new InvoiceHttpError(400, 'Invalid billDate.');
        invoice.billDate = d;
      }
      if (acquisitionSource !== undefined) invoice.acquisitionSource = acquisitionSource;
      if (packagingCost !== undefined && typeof packagingCost === 'number' && packagingCost >= 0) {
        invoice.packagingCost = packagingCost;
      }

      if (discount !== undefined) {
        if (typeof discount !== 'number' || discount < 0) throw new InvoiceHttpError(400, 'Discount must be a non-negative number.');
        if (discount > invoice.subtotal - returnCreditOf(invoice) + 0.01) {
          throw new InvoiceHttpError(400, 'Discount cannot be greater than the subtotal less the return credit.');
        }
        if (invoice.subtotal > 0 && discount === invoice.subtotal && discount !== invoice.discount && !isAdminRequest(req)) {
          throw new InvoiceHttpError(403, 'Only the owner can make a free (₹0) bill.');
        }
        if (invoice.coupon?.amount && discount + 0.001 < invoice.coupon.amount) {
          throw new InvoiceHttpError(400, `Discount can't go below the coupon's ₹${invoice.coupon.amount} (${invoice.coupon.code}).`);
        }
        invoice.discount = discount;
        invoice.total = Math.max(0, invoice.subtotal - discount - returnCreditOf(invoice));
      }

      if (payments !== undefined) {
        if (!Array.isArray(payments)) throw new InvoiceHttpError(400, 'payments must be an array.');
        const updatedPayments: IPayment[] = [];
        for (const p of payments) {
          if (typeof p.amount !== 'number' || p.amount < 0) {
            throw new InvoiceHttpError(400, 'Payment amount must be a non-negative number.');
          }
          if (!p.method || !['cash', 'online'].includes(p.method)) {
            throw new InvoiceHttpError(400, "Payment method must be 'cash' or 'online'.");
          }
          const writeoff = typeof p.writeoff === 'number' && p.writeoff > 0 ? p.writeoff : 0;
          if (p.amount > 0 || writeoff > 0) {
            const pDate = p.date ? new Date(p.date) : invoice.billDate ?? new Date();
            if (isNaN(pDate.getTime())) throw new InvoiceHttpError(400, 'Invalid payment date.');
            updatedPayments.push({ date: pDate, amount: p.amount, method: p.method, writeoff });
          }
        }
        // Staff may record new payments but not change or remove ones already recorded
        // (correcting past payments is admin-only, as on PATCH/DELETE /:id/payment/:index).
        if (req.user?.role === 'staff' && !keepsExistingPayments(invoice.payments ?? [], updatedPayments)) {
          throw new InvoiceHttpError(403, 'Only the store owner can change payments that are already recorded.');
        }
        const totalPaid = sumSettled(updatedPayments);
        if (totalPaid > invoice.total + 0.01) {
          throw new InvoiceHttpError(
            400,
            `Total payments (₹${totalPaid.toLocaleString('en-IN')}) cannot exceed invoice total (₹${invoice.total.toLocaleString('en-IN')}).`,
          );
        }
        invoice.payments = updatedPayments;
      }

      const totalPaid = sumSettled(invoice.payments);
      if (totalPaid >= invoice.total && invoice.total > 0) {
        invoice.billClearDate = invoice.payments[invoice.payments.length - 1]?.date ?? invoice.billDate ?? new Date();
      } else if (invoice.total === 0 && totalPaid === 0) {
        invoice.billClearDate = invoice.billDate ?? new Date();
      } else {
        delete invoice.billClearDate;
      }

      const onlinePaid = invoice.payments.filter((p: IPayment) => p.method === 'online').reduce((s: number, p: IPayment) => s + p.amount, 0);
      const paymentProcessingFee = Number((onlinePaid * (0.0195 * 1.18)).toFixed(2));
      invoice.paymentProcessingFee = paymentProcessingFee;
      const netContributionMargin = Math.max(
        0,
        Number((invoice.total - (invoice.totalCogs ?? 0) - (invoice.packagingCost ?? 0) - paymentProcessingFee).toFixed(2)),
      );
      invoice.netContributionMargin = netContributionMargin;
      invoice.contributionMarginPct = invoice.total > 0 ? Number(((netContributionMargin / invoice.total) * 100).toFixed(2)) : 0;
    });

    await respondWithInvoice(res, String(req.params.id));
  } catch (error) {
    if (sendHttpError(error, res)) return;
    next(error);
  }
};

// ── Pickup: goods waiting for the customer ───────────────────────────────────

/** GET /invoices/pickups — bills whose goods are not handed over yet, earliest promise first. */
export const getOpenPickups = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const open: any[] = await populateInvoice(Invoice.find({ pickupOpen: true } as any));
    const day = (i: any) => i.pickup?.promisedDay || '9999-12-31';
    res.json([...open].sort((a, b) => day(a).localeCompare(day(b))));
  } catch (error) {
    next(error);
  }
};

/** PATCH /invoices/:id/pickup — { state?, promisedDay?, told? } */
export const setPickup = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const invoiceId = String(req.params.id);
    await mutateInvoice(invoiceId, (invoice) => {
      const change = changePickup(invoice.pickup, req.body ?? {});
      if ('error' in change) throw new InvoiceHttpError(400, change.error);
      invoice.pickup = change.pickup;
    });
    await respondWithInvoice(res, invoiceId);
  } catch (error) {
    if (sendHttpError(error, res)) return;
    next(error);
  }
};

// ── ADD payment ──────────────────────────────────────────────────────────────

export const addPayment = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { amount, date, method, writeoff } = req.body as {
      amount?: number;
      date?: string;
      method?: 'cash' | 'online';
      writeoff?: number;
    };

    if (typeof amount !== 'number' || amount < 0) {
      res.status(400).json({ message: 'Amount must be a non-negative number.' });
      return;
    }
    if (!method || !['cash', 'online'].includes(method)) {
      res.status(400).json({ message: "method is required and must be 'cash' or 'online'." });
      return;
    }
    const discountAmount = writeoff ?? 0;
    if (typeof discountAmount !== 'number' || discountAmount < 0) {
      res.status(400).json({ message: 'Discount must be a non-negative number.' });
      return;
    }
    if (amount + discountAmount <= 0) {
      res.status(400).json({ message: 'Amount and discount cannot both be zero.' });
      return;
    }

    await mutateInvoice(String(req.params.id), (invoice) => {
      // A write-off is added to the invoice-level discount.
      const newDiscount = invoice.discount + discountAmount;
      if (discountAmount > 0 && newDiscount >= invoice.subtotal) {
        throw new InvoiceHttpError(400, 'Discount cannot equal or exceed the invoice subtotal.');
      }

      // Validate against the balance before this write-off is applied.
      const alreadyPaid = invoice.payments.reduce((sum: number, p: IPayment) => sum + p.amount, 0);
      if (amount + discountAmount > invoice.total - alreadyPaid + 0.01) {
        throw new InvoiceHttpError(400, 'Payment and discount exceed the outstanding balance.');
      }

      if (discountAmount > 0) {
        invoice.discount = newDiscount;
        invoice.total = Math.max(0, invoice.subtotal - newDiscount - returnCreditOf(invoice));
      }

      const paymentDate = date ? new Date(date) : new Date();
      if (amount > 0) invoice.payments.push({ date: paymentDate, amount, method });

      if (sumSettled(invoice.payments) >= invoice.total) invoice.billClearDate = paymentDate;
      else delete invoice.billClearDate;
    });

    await respondWithInvoice(res, String(req.params.id));
  } catch (error) {
    if (sendHttpError(error, res)) return;
    next(error);
  }
};

// ── UPDATE payment ───────────────────────────────────────────────────────────

export const updatePayment = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const index = parseInt(String(req.params.paymentIndex), 10);
    const { amount, method, date } = req.body as {
      amount?: number;
      method?: 'cash' | 'online';
      date?: string;
    };

    if (amount !== undefined && (typeof amount !== 'number' || amount <= 0)) {
      res.status(400).json({ message: 'amount must be a positive number.' });
      return;
    }
    if (method !== undefined && !['cash', 'online'].includes(method)) {
      res.status(400).json({ message: "method must be 'cash' or 'online'." });
      return;
    }
    const parsedDate = date !== undefined ? new Date(date) : undefined;
    if (parsedDate && Number.isNaN(parsedDate.getTime())) {
      res.status(400).json({ message: 'Invalid payment date.' });
      return;
    }

    await mutateInvoice(String(req.params.id), (invoice) => {
      if (isNaN(index) || index < 0 || index >= invoice.payments.length) {
        throw new InvoiceHttpError(400, 'Invalid payment index');
      }
      const payment = invoice.payments[index];
      if (amount !== undefined) payment.amount = amount;
      if (method !== undefined) payment.method = method;
      if (parsedDate) payment.date = parsedDate;

      const totalSettled = sumSettled(invoice.payments);
      if (totalSettled > invoice.total + 0.01) throw new InvoiceHttpError(400, 'Total payments exceed invoice total.');
      if (totalSettled >= invoice.total) {
        invoice.billClearDate = invoice.payments[invoice.payments.length - 1]?.date ?? new Date();
      } else {
        delete invoice.billClearDate;
      }
    });

    await respondWithInvoice(res, String(req.params.id));
  } catch (error) {
    if (sendHttpError(error, res)) return;
    next(error);
  }
};

// ── DELETE payment ───────────────────────────────────────────────────────────

export const deletePayment = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const index = parseInt(String(req.params.paymentIndex), 10);

    await mutateInvoice(String(req.params.id), (invoice) => {
      if (isNaN(index) || index < 0 || index >= invoice.payments.length) {
        throw new InvoiceHttpError(400, 'Invalid payment index');
      }
      invoice.payments.splice(index, 1);
      if (sumSettled(invoice.payments) >= invoice.total) {
        invoice.billClearDate = invoice.payments[invoice.payments.length - 1]?.date ?? new Date();
      } else {
        delete invoice.billClearDate;
      }
    });

    await respondWithInvoice(res, String(req.params.id));
  } catch (error) {
    if (sendHttpError(error, res)) return;
    next(error);
  }
};

// ── DELETE invoice ───────────────────────────────────────────────────────────

export const deleteInvoice = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const invoiceId = String(req.params.id);

    await runModelTransaction(async (t) => {
      const invoice = await t.get<any>(Invoice, invoiceId);
      if (!invoice) throw new InvoiceHttpError(404, 'Invoice not found');
      const itemIds: string[] = (invoice.items ?? []).map(idOf);
      const items = await t.getMany<any>(InvoiceItem, itemIds);
      // A coupon used on this bill can be used again (until it expires).
      const coupon = invoice.coupon?.code ? await t.get<any>(Coupon, invoice.coupon.code) : null;

      // Put frame pieces back (total and variant for newer lines, variant only for older ones).
      // Lines this bill took back from earlier bills: the return is undone with the bill.
      const returns: any[] = invoice.returns ?? [];
      const returnLines = await t.getMany<any>(InvoiceItem, [...new Set(returns.map((r) => String(r.invoiceItem)))]);
      const frameIds = [
        ...new Set(
          [...items.values(), ...returnLines.values()].filter((i) => i.frame).map((i) => idOf(i.frame)),
        ),
      ];
      const frames = await t.getMany<any>(Frame, frameIds);
      const wholesaleIds = [...items.values()].filter((i) => i.wholesaleItem).map((i) => idOf(i.wholesaleItem));
      const wsRead = wholesaleReadIds(wholesaleIds);
      const wholesaleItems = await t.getMany<any>(WholesaleItem, wsRead.legacyIds);
      for (const old of wholesaleItems.values()) if (old?.migratedTo) wsRead.fragranceIds.add(String(old.migratedTo));
      const wsFragrances = await t.getMany<any>(Fragrance, [...wsRead.fragranceIds]);
      const contactIds = [...items.values()].filter((i) => i.contactLens).map((i) => idOf(i.contactLens));
      const contacts = await t.getMany<any>(ContactLens, [...new Set(contactIds)]);
      // Counter-stock lenses this bill recorded taking go back on the shelf.
      const lensMoves = new LensStockMoves(t);
      const lensTaken = [...items.values()].map((i) => i.lensStockTaken).filter((x) => x?.length);
      await lensMoves.load([], lensTaken);
      for (const taken of lensTaken) lensMoves.give(taken);
      const restored = new Map<string, any>();
      for (const item of items.values()) {
        // Pieces already returned were put back when they came in.
        const kept = (item.quantity || 1) - (item.returnedQty || 0);
        if (item.frame && kept > 0) restoreFrameLine({ ...item, quantity: kept }, frames.get(idOf(item.frame)), restored);
      }
      const unreturned = new Map<string, number>();
      for (const r of returns) {
        const line = returnLines.get(String(r.invoiceItem));
        if (!line) continue;
        // Negative quantity takes the returned pieces back off the shelf, the same way they went on.
        if (line.frame) restoreFrameLine({ ...line, quantity: -r.quantity }, frames.get(idOf(line.frame)), restored);
        const lineId = String(r.invoiceItem);
        unreturned.set(lineId, (unreturned.get(lineId) ?? 0) + r.quantity);
      }

      for (const [id, set] of restored) {
        await t.update(Frame, id, { $set: set }, frames.get(id) ?? null);
      }

      // Put billed wholesale units back on the shelf (on the fragrance record since the catalogue merge).
      const wholesaleStock = new Map<string, number>();
      const fragranceStock = new Map<string, Record<string, any>>();
      for (const item of items.values()) {
        if (!item.wholesaleItem) continue;
        const id = idOf(item.wholesaleItem);
        const target = resolveWsTarget(id, wsFragrances, wholesaleItems);
        if (target) {
          const update = fragranceStock.get(target.fragranceId) ?? {};
          applyWsStock(target, item.quantity || 0, wsFragrances.get(target.fragranceId), update);
          fragranceStock.set(target.fragranceId, update);
          continue;
        }
        const ws = wholesaleItems.get(id);
        if (!ws) continue;
        wholesaleStock.set(id, (wholesaleStock.get(id) ?? (ws.stock || 0)) + (item.quantity || 0));
      }
      for (const [id, stock] of wholesaleStock) {
        await t.update(WholesaleItem, id, { stock }, wholesaleItems.get(id) ?? null);
      }
      // Contact lens boxes go back too.
      const contactStock = new Map<string, number>();
      for (const item of items.values()) {
        if (item.contactLens) moveBoxes(idOf(item.contactLens), contacts.get(idOf(item.contactLens)), item.quantity || 0, contactStock);
      }
      for (const [id, stock] of contactStock) await t.update(ContactLens, id, { stock }, contacts.get(id) ?? null);
      for (const [id, update] of fragranceStock) {
        await t.update(Fragrance, id, { $set: update }, wsFragrances.get(id) ?? null);
      }
      for (const [lineId, qty] of unreturned) {
        const line = returnLines.get(lineId);
        await t.update(InvoiceItem, lineId, { returnedQty: Math.max(0, (line?.returnedQty || 0) - qty) }, line ?? null);
      }
      await lensMoves.write();
      if (coupon && coupon.redeemedInvoice === invoiceId) await t.update(Coupon, invoice.coupon.code, RELEASE_COUPON, coupon);
      for (const id of itemIds) t.delete(InvoiceItem, id);
      t.delete(Invoice, invoiceId);
    });

    await PurchaseEntry.deleteMany({ purchaseInvoiceId: invoiceId, status: 'pending' }).catch(() => {});
    invalidateInvoiceLookupCache();
    res.json({ message: 'Invoice deleted' });
  } catch (error) {
    if (sendHttpError(error, res)) return;
    next(error);
  }
};

// ── ADD Item ─────────────────────────────────────────────────────────────────

export const addItemToInvoice = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const invoiceId = String(req.params.id);
    const body = req.body as any;

    // Lens items without a catalog reference are matched to (or added to) the lens catalog.
    const isLens =
      body.type === 'opticalLens' ||
      (!body.type && !body.frame && !body.fragrance && !body.wholesaleItem && (
        Boolean(body.lensBrand) ||
        Boolean(body.lensName) ||
        Boolean(body.lensType) ||
        Boolean(body.lensLabel) ||
        body.rightSpherical !== undefined ||
        body.leftSpherical !== undefined
      ));

    let newCatalogLens: CatalogLensFilter | null = null;
    if (isLens && (!body.opticalLens || !isValidId(body.opticalLens))) {
      const filter: CatalogLensFilter = {
        brand: body.lensBrand?.trim() || body.lensCompany?.trim() || 'Custom',
        name: body.lensName?.trim() || body.lensType?.trim() || 'Single Vision',
        category: body.lensCategory || body.lensType || 'Single Vision',
        index: body.lensIndex || null,
        coating: body.lensCoating || null,
        spherical: body.spherical === undefined ? null : body.spherical,
        cylinder: body.cylinder === undefined ? null : body.cylinder,
        addition: body.addition === undefined ? null : body.addition,
      };
      const found = await findCatalogLens(filter);
      if (found) body.opticalLens = idOf(found._id);
      else newCatalogLens = filter;
    }

    const refCount = [body.frame, body.opticalLens || newCatalogLens, body.fragrance].filter(Boolean).length;
    if (refCount > 1) {
      res.status(400).json({ message: 'Each invoice item cannot reference more than one of: frame, opticalLens, fragrance' });
      return;
    }
    if (typeof body.quantity !== 'number' || body.quantity <= 0) {
      res.status(400).json({ message: 'Quantity must be a positive number.' });
      return;
    }
    if (typeof body.price !== 'number' || body.price < 0) {
      res.status(400).json({ message: 'Price must be a non-negative number.' });
      return;
    }

    const lensSource = isLens ? sourceFromBody(body) : null;
    await mutateInvoice(
      invoiceId,
      async (invoice, items, t) => {
        // A counter-stock lens comes off the shelf (read before any write; refused if not in stock).
        const lensMoves = new LensStockMoves(t);
        let lensTaken: LensTake[] = [];
        if (lensSource === 'counter') {
          await lensMoves.load([body], []);
          lensTaken = lensMoves.take(body);
        }
        // Read the product first (all reads come before writes) so the line carries its cost.
        let productCostPrice: number | null = null;
        let frameDoc: any = null;
        if ((body.type === 'frame' || body.frame) && isValidId(body.frame)) {
          frameDoc = await t.get<any>(Frame, idOf(body.frame));
          productCostPrice = productCost('frame', frameDoc);
        } else if ((body.type === 'fragrance' || body.fragrance) && isValidId(body.fragrance)) {
          productCostPrice = productCost('fragrance', await t.get<any>(Fragrance, idOf(body.fragrance)), body.fragranceGrade);
        }
        if (newCatalogLens) {
          const created = await t.create<any>(OpticalLens, { ...newCatalogLens, sellPrice: body.price });
          body.opticalLens = created.id;
        }

        const doc: any = {
          quantity: body.quantity,
          price: body.price,
          invoice: invoiceId,
          invoiceId,
          invoiceNumber: invoice.invoiceNumber,
        };
        if (productCostPrice !== null) doc.costPrice = productCostPrice;
        if ((body.type === 'frame' || body.frame) && body.frame) {
          doc.frame = body.frame;
          const attrs = saleSnapshot(frameDoc, body.frameVariantLabel, body.frameAttrs);
          if (Object.keys(attrs).length) doc.frameAttrs = attrs;
          // The pieces come off the frame's total stock and the variant picked.
          const pending = new Map<string, any>();
          if (frameDoc) {
            if (body.frameVariantLabel) doc.frameVariantLabel = body.frameVariantLabel;
            moveFrameStock(idOf(body.frame), frameDoc, body.frameVariantLabel, -(body.quantity || 1), pending);
            doc.frameStockTaken = true;
          }
          const set = { ...(pending.get(idOf(body.frame)) ?? {}), ...learnFromSale(frameDoc, cleanFrameAttrs(body.frameAttrs)) };
          if (frameDoc && Object.keys(set).length) await t.update(Frame, idOf(body.frame), { $set: set }, frameDoc);
        }
        if ((body.type === 'fragrance' || body.fragrance) && body.fragrance) {
          doc.fragrance = body.fragrance;
          if (body.fragranceGrade) doc.fragranceGrade = body.fragranceGrade;
        }
        if (body.type === 'wholesale') {
          doc.type = 'wholesale';
          if (isValidId(body.wholesaleItem)) doc.wholesaleItem = idOf(body.wholesaleItem);
          doc.itemName = body.itemName?.trim() || 'Wholesale item';
          doc.unit = body.unit?.trim() || 'bottle';
          if (typeof body.costPrice === 'number') doc.costPrice = body.costPrice;
        }
        if (isLens || body.type === 'opticalLens' || body.opticalLens) {
          if (body.opticalLens) doc.opticalLens = body.opticalLens;
          doc.prescription = body.prescription;
          doc.eye = body.eye || 'both';
          doc.userName = body.userName;
          doc.spherical = body.spherical;
          doc.cylinder = body.cylinder;
          doc.axis = body.axis;
          doc.addition = body.addition;
          doc.lensLabel = body.lensLabel;
          doc.lensBrand = body.lensBrand || null;
          doc.lensName = body.lensName || null;
          doc.lensCategory = body.lensCategory || null;
          doc.lensIndex = body.lensIndex || null;
          doc.lensCoating = body.lensCoating || null;
          doc.lensMaterial = body.lensMaterial || null;
          doc.lensColor = body.lensColor || null;
          doc.lensCompany = body.lensCompany || null;
          doc.lensType = body.lensType || null;
          doc.rightEyeNumber = body.rightEyeNumber || null;
          doc.leftEyeNumber = body.leftEyeNumber || null;
          doc.rightSpherical = body.rightSpherical;
          doc.rightCylinder = body.rightCylinder;
          doc.rightAxis = body.rightAxis;
          doc.rightAddition = body.rightAddition;
          doc.leftSpherical = body.leftSpherical;
          doc.leftCylinder = body.leftCylinder;
          doc.leftAxis = body.leftAxis;
          doc.leftAddition = body.leftAddition;
          doc.isCustomLens = body.isCustomLens ?? !body.opticalLens;
          doc.type = 'opticalLens';
          Object.assign(doc, sourceFields(lensSource ?? 'ordered'));
          if (lensTaken.length) doc.lensStockTaken = lensTaken;
        }

        const created = await t.create<any>(InvoiceItem, doc);
        await lensMoves.write();
        invoice.items.push(created.id);
        items.set(created.id, created);
        recalcFromItems(invoice, items);
      },
      { loadItems: true },
    );

    try {
      await createPendingPurchasesForInvoice(invoiceId);
    } catch (purchaseErr) {
      console.warn('[addItemToInvoice] Auto-create pending purchase error:', purchaseErr);
    }

    await respondWithInvoice(res, invoiceId);
  } catch (error) {
    if (sendHttpError(error, res)) return;
    next(error);
  }
};

// ── REMOVE Item ──────────────────────────────────────────────────────────────

export const removeItemFromInvoice = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const invoiceId = String(req.params.id);
    const index = parseInt(String(req.params.itemIndex), 10);

    await mutateInvoice(
      invoiceId,
      async (invoice, items, t) => {
        if (invoice.items.length <= 1) throw new InvoiceHttpError(400, 'Invoice must have at least one item');
        if (isNaN(index) || index < 0 || index >= invoice.items.length) throw new InvoiceHttpError(400, 'Invalid item index');

        // The bill's coupon, read before any write: removing its item gives the coupon back.
        const coupon = invoice.coupon?.code ? await t.get<any>(Coupon, invoice.coupon.code) : null;
        // A removed frame line puts its pieces back (read before any write).
        const removed = items.get(invoice.items[index]);
        // So does a counter-stock lens line, for the lenses it recorded taking.
        const lensMoves = new LensStockMoves(t);
        if (removed?.lensStockTaken?.length) {
          await lensMoves.load([], [removed.lensStockTaken]);
          lensMoves.give(removed.lensStockTaken);
        }
        if (removed?.frame) {
          const frameId = idOf(removed.frame);
          const frameDoc = await t.get<any>(Frame, frameId);
          const pending = new Map<string, any>();
          restoreFrameLine(removed, frameDoc, pending);
          const set = pending.get(frameId);
          if (set) await t.update(Frame, frameId, { $set: set }, frameDoc);
        }
        if (removed?.contactLens) {
          const lensId = idOf(removed.contactLens);
          const lens = await t.get<any>(ContactLens, lensId);
          const boxes = new Map<string, number>();
          moveBoxes(lensId, lens, removed.quantity || 0, boxes);
          if (boxes.has(lensId)) await t.update(ContactLens, lensId, { stock: boxes.get(lensId) }, lens);
        }

        await lensMoves.write();
        const [removedId] = invoice.items.splice(index, 1);
        t.delete(InvoiceItem, removedId);
        items.delete(removedId);
        if (invoice.coupon && coupon && fitProblem(coupon, [...items.values()])) {
          invoice.discount = Math.max(0, (invoice.discount ?? 0) - (invoice.coupon.amount || 0));
          if (coupon && coupon.redeemedInvoice === invoiceId) await t.update(Coupon, invoice.coupon.code, RELEASE_COUPON, coupon);
          delete invoice.coupon;
        }
        recalcFromItems(invoice, items);
      },
      { loadItems: true },
    );

    await respondWithInvoice(res, invoiceId);
  } catch (error) {
    if (sendHttpError(error, res)) return;
    next(error);
  }
};

// ── RENUMBER all existing invoices ───────────────────────────────────────────
// POST /api/invoices/renumber
// Assigns INVxxxx/YY-YY numbers to all invoices ordered by billDate ASC.
// Safe to call multiple times — re-assigns all numbers from scratch.

export const renumberAllInvoices = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    await InvoiceCounter.deleteMany({});

    const invoices = await Invoice.find({}).sort({ billDate: 1, createdAt: 1 }).select('_id billDate').lean();

    const byYear: Record<string, typeof invoices> = {};
    for (const inv of invoices) {
      const fy = financialYear(new Date(inv.billDate));
      if (!byYear[fy]) byYear[fy] = [];
      byYear[fy].push(inv);
    }

    let totalUpdated = 0;
    const summary: Record<string, number> = {};

    for (const [fy, fyInvoices] of Object.entries(byYear)) {
      let seq = 0;
      const bulkOps = fyInvoices.map((inv) => {
        seq++;
        return {
          updateOne: {
            filter: { _id: inv._id },
            update: { $set: { invoiceNumber: formatInvoiceNo(seq, fy) } },
          },
        };
      });
      await Invoice.bulkWrite(bulkOps);
      await InvoiceCounter.findOneAndUpdate(
        { year: fy },
        { lastSeq: seq },
        { upsert: true }
      );
      totalUpdated += seq;
      summary[fy] = seq;
    }

    res.json({ message: `Renumbered ${totalUpdated} invoice(s)`, summary });
  } catch (error) {
    next(error);
  }
};

// ── UPDATE Item Inline ───────────────────────────────────────────────────────

const EDITABLE_ITEM_FIELDS = [
  'frameVariantLabel', 'itemName', 'unit', 'contactPower',
  'lensLabel', 'lensBrand', 'lensCompany', 'lensName', 'lensCategory', 'lensType', 'lensIndex',
  'lensCoating', 'lensMaterial', 'lensColor', 'isCustomLens', 'eye', 'prescription', 'userName',
  'rightEyeNumber', 'leftEyeNumber',
  'rightSpherical', 'rightCylinder', 'rightAxis', 'rightAddition',
  'leftSpherical', 'leftCylinder', 'leftAxis', 'leftAddition',
] as const;

export const updateItemInInvoice = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const invoiceId = String(req.params.id);
    const itemId = String(req.params.itemId);
    const { quantity, price, fragranceGrade } = req.body;
    // Descriptive fields an edit may change (lens spec, Rx powers, frame colour). The frame or
    // fragrance itself may be swapped for another one (see below); lens catalogue links may not.
    const descriptive: Record<string, unknown> = {};
    for (const key of EDITABLE_ITEM_FIELDS) {
      if (req.body[key] !== undefined) descriptive[key] = req.body[key];
    }

    if (typeof quantity !== 'number' || quantity <= 0) {
      res.status(400).json({ message: 'Quantity must be a positive number.' });
      return;
    }
    if (typeof price !== 'number' || price < 0) {
      res.status(400).json({ message: 'Price must be a non-negative number.' });
      return;
    }

    let lensSourceChange: { from: string; to: string } | null = null;
    await mutateInvoice(
      invoiceId,
      async (invoice, items, t) => {
        if (!invoice.items.includes(itemId)) throw new InvoiceHttpError(400, 'Item does not belong to this invoice');
        const existing = items.get(itemId) ?? null;
        const update: Record<string, any> = { ...descriptive, quantity, price };

        // Lens source and counter stock (reads first). A line already on counter stock is not taken
        // again; switching it away puts its lenses back; switching to counter takes them (or refuses).
        const lensMoves = new LensStockMoves(t);
        const isLensLine = !!existing && !existing.frame && !existing.fragrance && existing.type !== 'wholesale' && existing.type !== 'contactLens' &&
          (existing.type === 'opticalLens' || !!existing.lensType || !!existing.opticalLens);
        if (isLensLine) {
          const oldSource = sourceOfStored(existing);
          const newSource = bodyHasSource(req.body) ? sourceFromBody(req.body) : oldSource;
          const after = { ...existing, ...descriptive };
          const before: LensTake[] = existing.lensStockTaken ?? [];
          const lensChanged = needsKey(existing) !== needsKey(after);
          const giveBack = oldSource === 'counter' && (newSource !== 'counter' || lensChanged);
          const takeNew = newSource === 'counter' && (oldSource !== 'counter' || lensChanged);
          if (giveBack || takeNew) {
            await lensMoves.load(takeNew ? [after] : [], [before]);
            if (giveBack) lensMoves.give(before);
            update.lensStockTaken = takeNew ? lensMoves.take(after) : [];
          }
          if (newSource !== oldSource) {
            Object.assign(update, sourceFields(newSource));
            lensSourceChange = { from: oldSource, to: newSource };
          }
        }
        if (fragranceGrade !== undefined) update.fragranceGrade = fragranceGrade;
        // Contact lens boxes follow a quantity change.
        if (existing?.contactLens && (existing.quantity || 0) !== quantity) {
          const lensId = idOf(existing.contactLens);
          const lens = await t.get<any>(ContactLens, lensId);
          const boxes = new Map<string, number>();
          moveBoxes(lensId, lens, (existing.quantity || 0) - quantity, boxes);
          if (boxes.has(lensId)) await t.update(ContactLens, lensId, { stock: boxes.get(lensId) }, lens);
        }
        // Frame tags edited on a saved line: merged into its snapshot; model details also go to the frame.
        let frameLearn: { id: string; doc: any; set: Record<string, unknown> } | null = null;
        if (req.body.frameAttrs !== undefined && existing?.frame) {
          const sent = cleanFrameAttrs(req.body.frameAttrs);
          update.frameAttrs = { ...cleanFrameAttrs(existing.frameAttrs), ...sent };
          const frameId = isValidId(req.body.frame) ? idOf(req.body.frame) : idOf(existing.frame);
          const doc = await t.get<any>(Frame, frameId);
          frameLearn = { id: frameId, doc, set: learnFromSale(doc, sent) };
        }

        // A different frame / fragrance (or colour / grade) picked on the line: the line points to
        // it and takes its cost; stock of the old option goes back, the new option's comes off.
        const kind: 'frame' | 'fragrance' | null = existing?.frame ? 'frame' : existing?.fragrance ? 'fragrance' : null;
        if (kind && existing) {
          const oldId = idOf(existing[kind]);
          const newId = isValidId(req.body[kind]) ? idOf(req.body[kind]) : oldId;
          const labelKey = kind === 'frame' ? 'frameVariantLabel' : 'fragranceGrade';
          const oldLabel = existing[labelKey] ?? null;
          const newLabel = update[labelKey] !== undefined ? update[labelKey] || null : oldLabel;
          const changed = newId !== oldId || newLabel !== oldLabel;
          // Frame lines that took total stock also follow a quantity change.
          const qtyChanged = kind === 'frame' && existing.frameStockTaken && (existing.quantity || 1) !== (quantity || 1);
          let next: any = null;
          if (changed || qtyChanged) {
            const Model = kind === 'frame' ? Frame : Fragrance;
            const docs = await t.getMany<any>(Model, [...new Set([oldId, newId])]);
            next = docs.get(newId);
            if (!next) throw new InvoiceHttpError(404, `The new ${kind} was not found.`);
            const pending = new Map<string, any>();
            if (kind === 'frame') {
              // Old pieces back (as they were taken), new pieces off total and variant.
              restoreFrameLine(existing, docs.get(oldId), pending);
              moveFrameStock(newId, next, newLabel, -(quantity || 1), pending);
              update.frameStockTaken = true;
            } else {
              moveOptionStock(kind, oldId, docs.get(oldId), oldLabel, existing.quantity || 1, pending);
              moveOptionStock(kind, newId, next, newLabel, -(quantity || 1), pending);
            }
            for (const [id, set] of pending) await t.update(Model, id, { $set: set }, docs.get(id) ?? null);
          }
          if (changed) {
            update[kind] = newId;
            update.costPrice = productCost(kind, next, newLabel);
            if (kind === 'frame') {
              // Same model, other piece: keep the line's model tags, re-read colour / size / power.
              const { color: _c, size: _s, power: _p, ...modelTags } = cleanFrameAttrs(existing.frameAttrs);
              const kept = newId === oldId ? modelTags : {};
              update.frameAttrs = saleSnapshot(next, newLabel, { ...kept, ...cleanFrameAttrs(req.body.frameAttrs) });
            }
          }
        }
        if (frameLearn && Object.keys(frameLearn.set).length) {
          await t.update(Frame, frameLearn.id, { $set: frameLearn.set }, frameLearn.doc);
        }
        await t.update(InvoiceItem, itemId, update, existing);
        await lensMoves.write();
        if (existing) items.set(itemId, { ...existing, ...update });
        recalcFromItems(invoice, items);
      },
      { loadItems: true },
    );

    // The purchase side follows the source: nothing is bought for a counter lens; any other source
    // gets its pending purchase entry (createPendingPurchasesForInvoice skips lines that already have one).
    const change = lensSourceChange as { from: string; to: string } | null;
    if (change?.to === 'counter') {
      await PurchaseEntry.deleteMany({
        importedFrom: { $in: [itemId, `${itemId}_re`, `${itemId}_le`] },
        status: 'pending',
      }).catch((e: unknown) => console.warn('[updateItemInInvoice] pending purchase cleanup error:', e));
      invalidateInvoiceLookupCache();
    } else if (change) {
      try {
        await createPendingPurchasesForInvoice(invoiceId);
      } catch (purchaseErr) {
        console.warn('[updateItemInInvoice] Auto-create pending purchase error:', purchaseErr);
      }
    }

    await respondWithInvoice(res, invoiceId);
  } catch (error) {
    if (sendHttpError(error, res)) return;
    next(error);
  }
};

// ── DOWNLOAD today's invoices as Excel ───────────────────────────────────────

export const downloadTodayExcel = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const now = new Date();
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
    const endOfDay   = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

    const [invoices, shortNames] = await Promise.all([
      populateInvoice(Invoice.find({ billDate: { $gte: startOfDay, $lte: endOfDay } }).sort({ billDate: 1 })),
      getLensShortNames(),
    ]);

    const rows: Record<string, unknown>[] = [];

    for (const inv of invoices as any[]) {
      const customer = inv.customer as any;
      const lensItems = (inv.items as any[]).filter((item: any) => !item.frame && !item.fragrance && item.type !== 'wholesale' && item.type !== 'contactLens');
      for (const lensItem of lensItems) {
        rows.push({
          SHOP:    'AOH',
          INVOICE: inv.invoiceNumber ?? '',
          NAME:    customer?.name ?? '',
          DATE:    toExcelDate(new Date(inv.billDate)),
          LENS:    buildLensName(lensItem, shortNames),
          RESPH:   lensItem.rightSpherical  ?? '',
          RECYL:   lensItem.rightCylinder   ?? '',
          REAXIS:  lensItem.rightAxis       ?? '',
          READD:   lensItem.rightAddition   ?? '',
          LESPH:   lensItem.leftSpherical   ?? '',
          LECYL:   lensItem.leftCylinder    ?? '',
          LEAXIS:  lensItem.leftAxis        ?? '',
          LEADD:   lensItem.leftAddition    ?? '',
        });
      }
    }

    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(rows, {
      header: ['SHOP','INVOICE','NAME','DATE','LENS','RESPH','RECYL','REAXIS','READD','LESPH','LECYL','LEAXIS','LEADD'],
    });
    applyDateFormat(XLSX, ws);
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');

    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const dateStr = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="lens-${dateStr}.xlsx"`);
    res.send(buf);
  } catch (error) {
    next(error);
  }
};

// ── PUSH Invoice row to lensPrint.xlsx ───────────────────────────────────────

const LENS_PRINT_PATH = 'C:\\Users\\abbas\\Downloads\\lensPrint.xlsx';

const DATE_FMT = 'DD-MMM-YY';
const DATE_COL = 3; // 0-indexed: SHOP=0,INVOICE=1,NAME=2,DATE=3

function toExcelDate(d: Date): number {
  return Math.round((d.getTime() - new Date(Date.UTC(1899, 11, 30)).getTime()) / 86400000);
}

function applyDateFormat(XLSX: typeof XlsxLib, ws: XlsxLib.WorkSheet) {
  const ref = ws['!ref'];
  if (!ref) return;
  const range = XLSX.utils.decode_range(ref);
  for (let r = range.s.r + 1; r <= range.e.r; r++) {
    const cellRef = XLSX.utils.encode_cell({ r, c: DATE_COL });
    if (ws[cellRef] && ws[cellRef].t === 'n') {
      ws[cellRef].z = DATE_FMT;
    }
  }
}

export const pushToExcel = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const invoice = await populateInvoice(Invoice.findById(req.params.id));
    if (!invoice) {
      res.status(404).json({ message: 'Invoice not found' });
      return;
    }

    const customer = invoice.customer as any;
    const lensItem = (invoice.items as any[]).find((item: any) => !item.frame && !item.fragrance && item.type !== 'wholesale' && item.type !== 'contactLens');
    if (!lensItem) {
      res.status(400).json({ message: 'No optical lens item on this invoice' });
      return;
    }

    const lensName = buildLensName(lensItem, await getLensShortNames());

    const row = {
      SHOP: 'AOH',
      INVOICE: invoice.invoiceNumber ?? '',
      NAME: customer?.name ?? '',
      DATE: toExcelDate(new Date(invoice.billDate)),
      LENS: lensName,
      RESPH: lensItem.rightSpherical ?? '',
      RECYL: lensItem.rightCylinder ?? '',
      REAXIS: lensItem.rightAxis ?? '',
      READD: lensItem.rightAddition ?? '',
      LESPH: lensItem.leftSpherical ?? '',
      LECYL: lensItem.leftCylinder ?? '',
      LEAXIS: lensItem.leftAxis ?? '',
      LEADD: lensItem.leftAddition ?? '',
    };

    const XLSX = await import('xlsx');
    const wb = XLSX.readFile(LENS_PRINT_PATH);
    const ws = wb.Sheets[wb.SheetNames[0]];
    XLSX.utils.sheet_add_json(ws, [row], { skipHeader: true, origin: -1 });
    applyDateFormat(XLSX, ws);
    XLSX.writeFile(wb, LENS_PRINT_PATH);

    res.json({ message: 'Row added to lensPrint.xlsx', row });
  } catch (error) {
    next(error);
  }
};

// ── LOG unfulfilled demand (no invoice created) ───────────────────────────────

export const logDemand = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = req.body as DemandLogInput;
    if (typeof body.requestedQty !== 'number' || body.requestedQty <= 0) {
      res.status(400).json({ message: 'requestedQty must be a positive number.' });
      return;
    }
    const doc: any = {
      quantity: body.requestedQty,
      price: 0,
      fulfillmentSource: 'unfulfilled',
      requestedQty: body.requestedQty,
      fulfilledQty: 0,
      lensType: body.lensType || null,
      lensMaterial: body.lensMaterial || null,
      lensCoating: body.lensCoating || null,
      lensColor: body.lensColor || null,
      lensCompany: body.lensCompany || null,
      lensLabel: body.lensLabel || null,
      userName: body.customerName || null,
      rightSpherical: body.rightSpherical ?? null,
      rightCylinder: body.rightCylinder ?? null,
      rightAxis: body.rightAxis ?? null,
      rightAddition: body.rightAddition ?? null,
      leftSpherical: body.leftSpherical ?? null,
      leftCylinder: body.leftCylinder ?? null,
      leftAxis: body.leftAxis ?? null,
      leftAddition: body.leftAddition ?? null,
    };
    const item = await InvoiceItem.create(doc);
    res.status(201).json(item);
  } catch (error) {
    next(error);
  }
};
