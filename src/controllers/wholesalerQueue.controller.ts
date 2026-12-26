import { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { pickLabOrders } from '../services/labHistory';
import { InvoiceItem } from '../models/InvoiceItem.model';
import { Invoice } from '../models/Invoice.model';
import { PurchaseEntry } from '../models/PurchaseEntry.model';
import { Frame } from '../models/Frame.model';
import { invalidateInvoiceLookupCache } from './purchaseEntry.controller';
import { isBackfillDone } from '../lib/backfillMarker';
import { flagExpensiveOp } from '../lib/readMeter';

// Helper to format power values cleanly (+ for positive, - for negative, no sign for 0.00)
function formatPowerVal(val: number): string {
  if (Math.abs(val) < 0.0001) return '0.00';
  return `${val > 0 ? '+' : ''}${val.toFixed(2)}`;
}

// Resolve both eyes' power. Left eye copies the right only when the line is flagged
// same-number AND carries no left-eye data at all. New Rx lines default isSameNumber=true
// even with distinct eyes, so a per-field fallback would leak RE cyl/axis into an LE
// that simply has no cylinder.
function resolveEyes(item: any) {
  const right = {
    sph: item.rightSpherical ?? item.spherical ?? null,
    cyl: item.rightCylinder ?? item.cylinder ?? null,
    axis: item.rightAxis ?? item.axis ?? null,
    add: item.rightAddition ?? item.addition ?? null,
  };
  const ownLeft = {
    sph: item.leftSpherical ?? null,
    cyl: item.leftCylinder ?? null,
    axis: item.leftAxis ?? null,
    add: item.leftAddition ?? null,
  };
  const leftEmpty = Object.values(ownLeft).every((v) => v === null);
  const left = item.isSameNumber && leftEmpty ? { ...right } : ownLeft;
  return { right, left };
}

// Helper to format an eye Rx cleanly (e.g. "SPH 0.00 / CYL -3.50 × 180° | ADD +2.00")
function formatEyePower(
  sph: number | null | undefined,
  cyl: number | null | undefined,
  axis: number | null | undefined,
  add: number | null | undefined,
): string {
  if (sph === null && cyl === null && add === null && axis === null) return 'Plano / Normal';
  const parts: string[] = [];
  if (sph !== null && sph !== undefined) {
    parts.push(`SPH ${formatPowerVal(sph)}`);
  }
  if (cyl !== null && cyl !== undefined && Math.abs(cyl) >= 0.0001) {
    parts.push(`CYL ${formatPowerVal(cyl)}`);
    if (axis !== null && axis !== undefined) {
      parts.push(`× ${axis}°`);
    }
  }
  if (add !== null && add !== undefined && Math.abs(add) >= 0.0001) {
    parts.push(`ADD ${formatPowerVal(add)}`);
  }
  return parts.length > 0 ? parts.join(' ') : 'Plano';
}

// Helper to format eye summary power (e.g. "0.00 -3.50 × 180°" or "0.00 +0.50 × 90° Add 2.00" or "0.00 Add 2.25")
function formatEyeSummaryPower(
  sph: number | null | undefined,
  cyl: number | null | undefined,
  axis: number | null | undefined,
  add: number | null | undefined,
): string {
  const parts: string[] = [];
  const sphVal = sph ?? 0;
  const sphStr = Math.abs(sphVal) < 0.0001 ? '0.00' : sphVal > 0 ? `+${sphVal.toFixed(2)}` : `${sphVal.toFixed(2)}`;
  parts.push(sphStr);

  if (cyl !== null && cyl !== undefined && Math.abs(cyl) >= 0.0001) {
    const cylStr = Math.abs(cyl) < 0.0001 ? '0.00' : cyl > 0 ? `+${cyl.toFixed(2)}` : `${cyl.toFixed(2)}`;
    let cylAxis = cylStr;
    if (axis !== null && axis !== undefined) {
      cylAxis += ` × ${axis}°`;
    }
    parts.push(cylAxis);
  }

  if (add !== null && add !== undefined && Math.abs(add) >= 0.0001) {
    parts.push(`Add ${Math.abs(add).toFixed(2)}`);
  }

  return parts.join(' ');
}

// Helper to format compact lens specs (e.g. "PG HC KT", "CR HC", "PG HC", "HC KT", "ARC Progressive")
function formatCompactLensSpecs(item: any): string {
  const parts: string[] = [];
  const type = (item.lensType || item.lensCategory || item.opticalLens?.category || '').toLowerCase();
  const mat = (item.lensMaterial || '').toLowerCase();
  const coat = (item.lensCoating || item.opticalLens?.coating || '').toLowerCase();
  const col = (item.lensColor || '').toLowerCase();
  const fullText = `${type} ${mat} ${coat} ${col} ${item.opticalLens?.name || ''}`.toLowerCase();

  // 1. Color / Photochromic prefix
  if (fullText.includes('photo brown') || fullText.includes('pb') || fullText.includes('brown')) {
    parts.push('PB');
  } else if (
    fullText.includes('photo') ||
    fullText.includes('photochromic') ||
    fullText.includes('pg') ||
    fullText.includes('grey') ||
    fullText.includes('gray')
  ) {
    parts.push('PG');
  } else if (mat.includes('cr') || mat.includes('fiber') || mat.includes('cr-39')) {
    if (!type.includes('bifocal') && !type.includes('kryptok') && !type.includes('kt')) {
      parts.push('CR');
    }
  } else if (mat.includes('glass')) {
    parts.push('Glass');
  } else if (mat.includes('pc') || mat.includes('poly')) {
    parts.push('PC');
  }

  // 2. Coating
  if (
    fullText.includes('bb') ||
    fullText.includes('blue block') ||
    fullText.includes('blue cut') ||
    fullText.includes('blue light') ||
    fullText.includes('uv420')
  ) {
    parts.push('BB');
  } else if (
    fullText.includes('arc') ||
    fullText.includes('anti-glare') ||
    fullText.includes('anti-reflective') ||
    fullText.includes('anti glare') ||
    fullText.includes('hmc') ||
    fullText.includes('green')
  ) {
    parts.push('ARC');
  } else if (
    fullText.includes('hc') ||
    fullText.includes('hard coat') ||
    fullText.includes('hardcoat') ||
    fullText.includes('hard-coat')
  ) {
    parts.push('HC');
  }

  // 3. Lens Type Suffix
  if (
    fullText.includes('d-bifocal') ||
    fullText.includes('d bifocal') ||
    fullText.includes('flat top') ||
    fullText.includes('flattop')
  ) {
    parts.push('D-Bifocal');
  } else if (
    fullText.includes('bifocal') ||
    fullText.includes('kryptok') ||
    fullText.includes('kt') ||
    fullText.includes('round bifocal')
  ) {
    parts.push('KT');
  } else if (
    fullText.includes('progressive') ||
    fullText.includes('pal') ||
    fullText.includes('varilux')
  ) {
    parts.push('Progressive');
  }

  if (parts.length === 0) {
    if (item.lensType) parts.push(item.lensType);
    if (item.lensCoating) parts.push(item.lensCoating);
  }

  return parts.join(' ');
}

/**
 * Filter for the lab queue. Uses the derived isLabItem / isOpenLabJob flags (native Firestore
 * queries) once `backfillLabFlags` has run; until then it falls back to the legacy `$or` filter,
 * which scans every invoice item.
 */
async function buildLabQueueQuery(statusFilter: string): Promise<Record<string, any>> {
  if (await isBackfillDone('labFlagsBackfill')) {
    const query: Record<string, any> = { isLabItem: true };
    if (statusFilter === 'pending') {
      query.isOpenLabJob = true;
    } else if (statusFilter === 'sent') {
      query.sentToWholesaler = true;
      query.labStatus = { $in: ['sent', 'pending'] };
    } else if (statusFilter === 'received') {
      query.labStatus = { $in: ['received', 'fitted'] };
    } else if (statusFilter === 'fitted') {
      query.labStatus = 'fitted';
    } else if (statusFilter === 'completed') {
      query.labStatus = 'completed';
    }
    return query;
  }

  flagExpensiveOp(
    'wholesaler:legacy-scan',
    'lab flags are not backfilled; scanning all invoice items. Run src/scripts/backfillLabFlags.ts --apply.',
    false,
  );
  const query: Record<string, any> = {
    $or: [
      { type: 'opticalLens' },
      { fulfillmentSource: 'ordered' },
      { lensType: { $exists: true, $ne: null } },
      { opticalLens: { $exists: true, $ne: null } },
    ],
  };
  if (statusFilter === 'pending') {
    query.labStatus = { $nin: ['received', 'fitted', 'completed', 'cancelled'] };
  } else if (statusFilter === 'sent') {
    query.sentToWholesaler = true;
    query.labStatus = { $in: ['sent', 'pending'] };
  } else if (statusFilter === 'received') {
    query.labStatus = { $in: ['received', 'fitted'] };
  } else if (statusFilter === 'fitted') {
    query.labStatus = 'fitted';
  } else if (statusFilter === 'completed') {
    query.labStatus = 'completed';
  }
  return query;
}

// ── GET /api/wholesaler-queue/count ───────────────────────────────────────────
// Count only (one aggregate read) for badges that don't need the item list.
export const getLabQueueCount = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const statusFilter = (req.query.status as string) || 'pending';
    const query = await buildLabQueueQuery(statusFilter);
    const count = await InvoiceItem.countDocuments(query);
    res.json({ count });
  } catch (error) {
    next(error);
  }
};

/** A lens job as the lab screens show it: powers in words, the frame, and whose bill it is on. */
function describeLabItem(item: any, ctx: { pairedFrameName?: string | null; pairedFrameCode?: string | null; [k: string]: any } | null) {
  const { right, left } = resolveEyes(item);
  const { sph: rightSph, cyl: rightCyl, axis: rightAxis, add: rightAdd } = right;
  const { sph: leftSph, cyl: leftCyl, axis: leftAxis, add: leftAdd } = left;

  const frameData = item.frame || null;
  const fallbackCtx = {
    invoiceNumber: 'Direct Order',
    invoiceId: '',
    billDate: item.createdAt,
    customerName: item.userName || 'Direct Client',
    customerPhone: '',
    pairedFrameName: item.frameVariantLabel || null,
    pairedFrameCode: null,
  };

  const reRx = formatEyePower(rightSph, rightCyl, rightAxis, rightAdd);
  const leRx = formatEyePower(leftSph, leftCyl, leftAxis, leftAdd);
  const isSameEye = reRx === leRx;
  const reSummary = formatEyeSummaryPower(rightSph, rightCyl, rightAxis, rightAdd);
  const leSummary = formatEyeSummaryPower(leftSph, leftCyl, leftAxis, leftAdd);
  const compactSpecs = formatCompactLensSpecs(item);

  return {
    ...item,
    reSummary,
    leSummary,
    compactSpecs,
    labStatus: item.labStatus || (item.sentToWholesaler ? 'sent' : 'pending'),
    formattedRx: {
      re: reRx,
      le: leRx,
      reSummary,
      leSummary,
      be: isSameEye ? reRx : null,
      isSameEyePower: isSameEye,
      raw: {
        re: { sph: rightSph, cyl: rightCyl, axis: rightAxis, add: rightAdd },
        le: { sph: leftSph, cyl: leftCyl, axis: leftAxis, add: leftAdd },
      },
    },
    pairedFrame: frameData
      ? {
          name: frameData.houseName || frameData.name,
          companyName: frameData.companyName,
          frameCode: frameData.frameCode,
        }
      : ctx?.pairedFrameName
      ? {
          name: ctx.pairedFrameName,
          companyName: '',
          frameCode: ctx.pairedFrameCode || '',
        }
      : item.frameVariantLabel
      ? {
          name: item.frameVariantLabel,
          companyName: '',
          frameCode: '',
        }
      : null,
    _ctx: ctx || fallbackCtx,
  };
}

// ── GET /api/wholesaler-queue/history ─────────────────────────────────────────
// Every lens order given to a wholesaler, newest first. Costs only for the owner.
export const getLabHistory = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const [items, invoices, purchases] = await Promise.all([
      InvoiceItem.find({ isLabItem: true }).populate('frame', 'name companyName houseName frameCode').populate('opticalLens', 'name brand category coating index').lean(),
      Invoice.find({}).select('customer invoiceNumber billDate items').populate('customer', 'name mobileNumber').lean(),
      PurchaseEntry.find({}).lean(),
    ]);
    // Older lens lines do not name their bill, but the bill lists them.
    const billOf = new Map<string, any>();
    for (const inv of invoices as any[]) for (const it of inv.items ?? []) billOf.set(String(it?._id ?? it), inv);
    const owner = req.user?.role === 'admin';
    const rows = pickLabOrders(items as any[], purchases as any[]).map(({ item, facts }) => {
      const inv = billOf.get(String(item._id));
      const cust = inv?.customer as { name?: string; mobileNumber?: string } | null;
      const ctx = inv
        ? { invoiceId: String(inv._id), invoiceNumber: inv.invoiceNumber ?? null, billDate: inv.billDate, customerName: cust?.name ?? item.userName ?? 'Walk-in Client', customerPhone: cust?.mobileNumber ?? '', pairedFrameName: item.frameVariantLabel || null, pairedFrameCode: null }
        : null;
      return { ...describeLabItem(item, ctx), ...facts, ...(owner ? {} : { cost: undefined, costPerPair: undefined }) };
    });
    res.json({ count: rows.length, items: rows });
  } catch (error) {
    next(error);
  }
};

// ── GET /api/wholesaler-queue ─────────────────────────────────────────────────
export const getPendingOrderItems = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const statusFilter = (req.query.status as string) || 'all';
    const dateQuery = req.query.date as string | undefined;
    const requestedLimit = parseInt(String(req.query.limit ?? ''), 10);

    const query = await buildLabQueueQuery(statusFilter);

    if (dateQuery) {
      const startOfDay = new Date(dateQuery);
      startOfDay.setHours(0, 0, 0, 0);
      const endOfDay = new Date(dateQuery);
      endOfDay.setHours(23, 59, 59, 999);
      query.createdAt = { $gte: startOfDay, $lte: endOfDay };
    }

    // Open jobs (pending / sent) are naturally small. History views are capped so they stay cheap.
    const isHistoryView = !['pending', 'sent'].includes(statusFilter);
    const limit = requestedLimit > 0 ? Math.min(requestedLimit, 500) : isHistoryView && !dateQuery ? 200 : 0;

    let itemQuery = InvoiceItem.find(query)
      .populate('frame', 'name companyName houseName frameCode web')
      .populate('opticalLens', 'name brand category coating index')
      .sort({ createdAt: -1 });
    if (limit > 0) itemQuery = itemQuery.limit(limit);
    const items = await itemQuery.lean();

    if (items.length === 0) {
      res.json({ count: 0, items: [] });
      return;
    }

    // Reverse-lookup: resolve invoices that reference these items
    const directInvoiceIds = Array.from(
      new Set(
        items
          .map((i: any) => (i.invoice?._id || i.invoice?.id || i.invoice || i.invoiceId)?.toString())
          .filter(Boolean),
      ),
    );

    let invoices: any[] = [];
    if (directInvoiceIds.length > 0) {
      invoices = await Invoice.find({ _id: { $in: directInvoiceIds } })
        .select('customer invoiceNumber billDate items')
        .populate('customer', 'name mobileNumber')
        .lean();
    }

    // Map: itemId -> invoice & customer context
    const itemCtx = new Map<
      string,
      {
        invoiceNumber: string | null;
        invoiceId: string;
        billDate: Date;
        customerName: string;
        customerPhone: string;
        pairedFrameName?: string | null;
        pairedFrameCode?: string | null;
      }
    >();

    const invoiceMap = new Map<string, any>(invoices.map((inv) => [(inv._id || inv.id).toString(), inv]));

    for (const item of items) {
      const invId = (item.invoice?._id || item.invoice?.id || item.invoice || item.invoiceId)?.toString();
      const itemId = (item._id || item.id).toString();

      if (invId && invoiceMap.has(invId)) {
        const inv = invoiceMap.get(invId)!;
        const cust = inv.customer as { name?: string; mobileNumber?: string } | null;
        itemCtx.set(itemId, {
          invoiceId: invId,
          invoiceNumber: inv.invoiceNumber ?? item.invoiceNumber ?? null,
          billDate: inv.billDate || item.createdAt,
          customerName: cust?.name ?? item.userName ?? 'Walk-in Client',
          customerPhone: cust?.mobileNumber ?? '',
          pairedFrameName: item.frameVariantLabel || null,
          pairedFrameCode: null,
        });
      }
    }

    const enriched = items.map((item: any) => describeLabItem(item, itemCtx.get(String(item._id)) ?? null));

    res.json({ count: enriched.length, items: enriched });
  } catch (error) {
    next(error);
  }
};

// ── GET /api/wholesaler-queue/summary ─────────────────────────────────────────
// Generates the daily 7:00–7:30 PM wholesaler reconciliation summary
export const getDailyWholesalerSummary = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const targetDateStr = (req.query.date as string) || new Date().toISOString().slice(0, 10);
    const startOfDay = new Date(targetDateStr);
    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date(targetDateStr);
    endOfDay.setHours(23, 59, 59, 999);

    // Find all lens items created or dispatched today
    const fetched = await InvoiceItem.find({
      $or: [
        { createdAt: { $gte: startOfDay, $lte: endOfDay } },
        { wholesalerOrderDate: { $gte: startOfDay, $lte: endOfDay } },
        { fulfillmentSource: 'ordered', sentToWholesaler: { $ne: true } },
      ],
      $and: [
        {
          $or: [
            { lensType: { $exists: true, $ne: null } },
            { opticalLens: { $exists: true, $ne: null } },
            { fulfillmentSource: 'ordered' },
          ],
        },
      ],
    })
      .populate('frame', 'name companyName houseName frameCode')
      .populate('opticalLens', 'name brand category coating index')
      .sort({ createdAt: 1 })
      .lean();
    // Lenses off our counter or bought from a local wholesaler are not part of this wholesaler's order.
    const items = fetched.filter((i: any) => !(i.fulfillmentSource === 'local' || (i.fulfillmentSource === 'stock' && i.sentToWholesaler === false)));

    // Map invoices for frame context and invoice numbers (strictly no customer personal details sent to wholesaler)
    const itemIds = items.map((i) => i._id);
    const invoices = await Invoice.find({ items: { $in: itemIds } })
      .populate({
        path: 'items',
        populate: { path: 'frame', select: 'name companyName houseName frameCode' },
      })
      .lean();

    const itemCtx = new Map<string, any>();
    for (const inv of invoices) {
      const invItems = (inv.items as any[]) || [];
      const frameItem = invItems.find((it) => it.frame || it.type === 'frame');
      const frameObj = frameItem?.frame as any;
      const frameName = frameObj?.houseName || frameObj?.name || frameItem?.lensBrand || null;
      const frameCode = frameObj?.frameCode || null;

      for (const itemRef of inv.items) {
        const key = (itemRef._id || itemRef).toString();
        if (!itemCtx.has(key)) {
          itemCtx.set(key, {
            invoiceId: (inv._id as mongoose.Types.ObjectId).toString(),
            invoiceNumber: inv.invoiceNumber ?? 'N/A',
            frameName,
            frameCode,
          });
        }
      }
    }

    let totalPairs = 0;
    let totalLenses = 0;
    const lensTypeCounts: Record<string, number> = {};
    const coatingCounts: Record<string, number> = {};

    const summaryItems = items.map((item: any, idx: number) => {
      const qty = item.quantity || 1;
      const eye = item.eye || 'both';
      const pairQty = eye === 'left' || eye === 'right' ? qty * 0.5 : qty;
      totalPairs += pairQty;
      const numLenses = eye === 'both' ? qty * 2 : qty;
      totalLenses += numLenses;

      const typeKey = item.lensType || item.lensCategory || item.opticalLens?.category || 'Single Vision';
      lensTypeCounts[typeKey] = (lensTypeCounts[typeKey] || 0) + pairQty;

      const coatingKey = item.lensCoating || item.opticalLens?.coating || 'White / Hard Coat';
      coatingCounts[coatingKey] = (coatingCounts[coatingKey] || 0) + pairQty;

      const { right, left } = resolveEyes(item);
      const { sph: rightSph, cyl: rightCyl, axis: rightAxis, add: rightAdd } = right;
      const { sph: leftSph, cyl: leftCyl, axis: leftAxis, add: leftAdd } = left;

      const ctx = itemCtx.get((item._id as mongoose.Types.ObjectId).toString());
      const frameName = item.frame?.houseName || item.frame?.name || ctx?.frameName || item.frameVariantLabel || 'Customer Own Frame';
      const frameCode = item.frame?.frameCode || ctx?.frameCode || '';

      const material = item.lensMaterial || (item.opticalLens?.category ? 'Fiber' : 'CR-39');
      const lensCompany = item.lensCompany || item.lensBrand || item.opticalLens?.brand || '';
      const color = item.lensColor || '';
      const lensIndex = item.lensIndex || item.opticalLens?.index || '';

      const reFormatted = formatEyePower(rightSph, rightCyl, rightAxis, rightAdd);
      const leFormatted = formatEyePower(leftSph, leftCyl, leftAxis, leftAdd);
      const isSameEyePower = reFormatted === leFormatted;

      const reSummary = formatEyeSummaryPower(rightSph, rightCyl, rightAxis, rightAdd);
      const leSummary = formatEyeSummaryPower(leftSph, leftCyl, leftAxis, leftAdd);
      const compactSpecs = formatCompactLensSpecs(item);

      return {
        jobNo: idx + 1,
        itemId: (item._id as mongoose.Types.ObjectId).toString(),
        invoiceNumber: ctx?.invoiceNumber || 'Direct Order',
        frameName,
        frameCode,
        lensCompany,
        lensType: typeKey,
        material,
        coating: coatingKey,
        color,
        lensIndex,
        quantity: qty,
        pairQuantity: pairQty,
        eye,
        numLenses,
        re: reFormatted,
        le: leFormatted,
        reSummary,
        leSummary,
        compactSpecs,
        isSameEyePower,
        be: isSameEyePower ? reFormatted : null,
        sentToWholesaler: !!item.sentToWholesaler,
        labStatus: item.labStatus || (item.sentToWholesaler ? 'sent' : 'pending'),
      };
    });

    res.json({
      date: targetDateStr,
      totalJobs: summaryItems.length,
      totalPairs,
      totalLenses,
      breakdown: {
        byType: lensTypeCounts,
        byCoating: coatingCounts,
      },
      items: summaryItems,
    });
  } catch (error) {
    next(error);
  }
};

// Builds (unsaved) the lab-queue line for a direct order — shared with optician fitting jobs.
export function buildDirectLabItem(orderData: any) {
  const {
    customerName,
    customerPhone,
    frameName,
    frameCode,
    lensType,
    lensCompany,
    lensMaterial,
    lensCoating,
    lensColor,
    lensIndex,
    eye,
    quantity,
    price,
    notes,
    rightSpherical,
    rightCylinder,
    rightAxis,
    rightAddition,
    leftSpherical,
    leftCylinder,
    leftAxis,
    leftAddition,
    isSameNumber,
  } = orderData;

  const frameLabel = frameName
    ? frameCode
      ? `${frameName} (${frameCode})`
      : frameName
    : undefined;

  return new InvoiceItem({
    type: 'opticalLens',
    userName: customerName?.trim() || 'Walk-in Client',
    lensType: lensType || 'Single Vision',
    lensCompany: lensCompany || 'Local',
    lensMaterial: lensMaterial || 'Fiber',
    lensCoating: lensCoating || 'Hard Coat',
    lensColor: lensColor || 'White',
    lensIndex: lensIndex || '',
    frameVariantLabel: frameLabel,
    eye: eye || 'both',
    quantity: typeof quantity === 'number' && quantity > 0 ? quantity : 1,
    price: typeof price === 'number' ? price : 0,
    lensLabel: notes?.trim() || (customerPhone ? `Phone: ${customerPhone}` : undefined),
    isCustomLens: true,
    isSameNumber: !!isSameNumber,
    fulfillmentSource: 'ordered',
    sentToWholesaler: false,
    labStatus: 'pending',
    rightSpherical: rightSpherical !== undefined && rightSpherical !== '' && rightSpherical !== null ? Number(rightSpherical) : null,
    rightCylinder: rightCylinder !== undefined && rightCylinder !== '' && rightCylinder !== null ? Number(rightCylinder) : null,
    rightAxis: rightAxis !== undefined && rightAxis !== '' && rightAxis !== null ? Number(rightAxis) : null,
    rightAddition: rightAddition !== undefined && rightAddition !== '' && rightAddition !== null ? Number(rightAddition) : null,
    leftSpherical: isSameNumber
      ? (rightSpherical !== undefined && rightSpherical !== '' && rightSpherical !== null ? Number(rightSpherical) : null)
      : (leftSpherical !== undefined && leftSpherical !== '' && leftSpherical !== null ? Number(leftSpherical) : null),
    leftCylinder: isSameNumber
      ? (rightCylinder !== undefined && rightCylinder !== '' && rightCylinder !== null ? Number(rightCylinder) : null)
      : (leftCylinder !== undefined && leftCylinder !== '' && leftCylinder !== null ? Number(leftCylinder) : null),
    leftAxis: isSameNumber
      ? (rightAxis !== undefined && rightAxis !== '' && rightAxis !== null ? Number(rightAxis) : null)
      : (leftAxis !== undefined && leftAxis !== '' && leftAxis !== null ? Number(leftAxis) : null),
    leftAddition: isSameNumber
      ? (rightAddition !== undefined && rightAddition !== '' && rightAddition !== null ? Number(rightAddition) : null)
      : (leftAddition !== undefined && leftAddition !== '' && leftAddition !== null ? Number(leftAddition) : null),
  });
}

// ── POST /api/wholesaler-queue/direct-order ──────────────────────────────────
// Allows logging a custom customer lens directly into the wholesale lab queue without an invoice (supports single order or batch)
export const createDirectLabOrder = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const rawOrders = Array.isArray(req.body)
      ? req.body
      : Array.isArray(req.body?.orders)
      ? req.body.orders
      : [req.body];

    const createdItems: any[] = [];

    for (const orderData of rawOrders) {
      const itemDoc = buildDirectLabItem(orderData);
      // save() of a new doc returns the stored one; itemDoc itself has no id.
      createdItems.push(await itemDoc.save());
    }

    res.status(201).json({
      message:
        createdItems.length > 1
          ? `${createdItems.length} direct customer lab orders logged successfully`
          : 'Direct customer lab order logged successfully',
      item: createdItems[0],
      items: createdItems,
      count: createdItems.length,
    });
  } catch (error) {
    next(error);
  }
};

/** The purchase lines one lens job makes: one per eye when both powers are known. */
function purchaseLinesFor(item: any, inv: any, now: Date): Record<string, any>[] {
  const pendingEntries: Record<string, any>[] = [];
  const eye = item.eye as string | null | undefined;
  const itemIdStr = String(item._id || item.id);
  const clientLabel = inv?.customerName || item.userName || item.lensLabel || 'Lens Order';
  const supplierInvoiceRef = inv?.invoiceNumber || undefined;
  const purchaseInvoiceId = inv?._id ? String(inv._id) : undefined;

  const unitSellPrice = typeof item.price === 'number' && item.price > 0 ? item.price : undefined;

  const skuBase = {
    status: 'pending' as const,
    qty: item.quantity || 1,
    notes: clientLabel,
    lensType: item.lensType ?? null,
    material: item.lensMaterial ?? null,
    coating: item.lensCoating ?? null,
    color: item.lensColor || 'White',
    purchaseDate: now,
    wholesalerOrderDate: now,
    supplierInvoiceRef,
    purchaseInvoiceId,
    unitSellPrice,
  };

  const { right, left } = resolveEyes(item);
  const rightSph = right.sph;
  const leftSph = left.sph;

  if ((eye === 'both' || !eye) && rightSph !== null && leftSph !== null) {
    pendingEntries.push({
      ...skuBase,
      notes: `${clientLabel} (RE)`,
      importedFrom: `${itemIdStr}_re`,
      sph: rightSph,
      cyl: right.cyl ?? 0,
      add: right.add,
      eye: 'right',
    });
    pendingEntries.push({
      ...skuBase,
      notes: `${clientLabel} (LE)`,
      importedFrom: `${itemIdStr}_le`,
      sph: leftSph,
      cyl: left.cyl ?? 0,
      add: left.add,
      eye: 'left',
    });
  } else {
    const sph = rightSph ?? leftSph ?? null;
    const cyl = item.rightCylinder ?? item.leftCylinder ?? item.cylinder ?? 0;
    const add = item.rightAddition ?? item.leftAddition ?? item.addition ?? null;
    const eyeSuffix = eye === 'left' ? 'le' : eye === 'right' ? 're' : 'be';

    pendingEntries.push({
      ...skuBase,
      notes: eye ? `${clientLabel} (${eye === 'left' ? 'LE' : 'RE'})` : clientLabel,
      importedFrom: `${itemIdStr}_${eyeSuffix}`,
      sph,
      cyl,
      add,
      eye: eye ?? 'both',
    });
  }
  return pendingEntries;
}

// ── POST /api/wholesaler-queue/send ──────────────────────────────────────────
export const markSentToWholesaler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const { ids } = req.body as { ids?: unknown };

    if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => typeof id === 'string')) {
      res.status(400).json({ message: 'ids must be a non-empty array of strings.' });
      return;
    }

    const objectIds = ids.map((id) => String(id));

    const items = await InvoiceItem.find({
      _id: { $in: objectIds },
    }).lean();

    if (items.length === 0) {
      res.status(404).json({ message: 'No items found matching the given IDs.' });
      return;
    }

    const now = new Date();
    const pendingEntries: object[] = [];

    const invoices = await Invoice.find({
      items: { $in: objectIds },
    }).lean();

    for (const item of items) {
      const inv = invoices.find((iv: any) => Array.isArray(iv.items) && iv.items.some((itId: any) => String(itId) === String(item._id || item.id)));
      pendingEntries.push(...purchaseLinesFor(item, inv, now));
    }

    await InvoiceItem.updateMany(
      { _id: { $in: objectIds } },
      {
        $set: {
          sentToWholesaler: true,
          wholesalerOrderDate: now,
          labStatus: 'sent',
        },
      },
    );

    if (pendingEntries.length > 0) {
      await PurchaseEntry.insertMany(pendingEntries);
      invalidateInvoiceLookupCache();
    }

    res.json({ count: objectIds.length, sentAt: now });
  } catch (error) {
    next(error);
  }
};

/** `importedFrom` values of the purchase lines made from these lens items, one per eye. */
const purchaseKeys = (ids: string[]) => ids.flatMap((id) => [id, `${id}_re`, `${id}_le`, `${id}_be`]);

// ── PATCH /api/wholesaler-queue/status ─────────────────────────────────────────
// Moves jobs to any step, one or many at once. 'pending' takes back a send: the job is to order again.
export const updateLabOrderStatus = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const body = req.body || {};
    const rawIds: string[] = Array.isArray(body.ids)
      ? body.ids
      : body.id
      ? [body.id]
      : [];
    const status: string | undefined = body.status;

    if (rawIds.length === 0 || !status) {
      res.status(400).json({ message: 'Item id / ids array and status are required.' });
      return;
    }

    if (!['pending', 'sent', 'received', 'fitted', 'completed', 'cancelled'].includes(status)) {
      res.status(400).json({ message: 'Invalid status value.' });
      return;
    }

    const cleanIds = rawIds.map((id) => (id && typeof id === 'object' ? String(id) : String(id)));
    const now = new Date();
    const updateDoc: Record<string, any> = { labStatus: status };

    if (status === 'received') {
      updateDoc.labReceivedDate = now;
      // Only the purchases these lenses made; other pending purchases have not come yet.
      const keys = purchaseKeys(cleanIds);
      for (let i = 0; i < keys.length; i += 30) {
        await PurchaseEntry.updateMany({ importedFrom: { $in: keys.slice(i, i + 30) }, status: 'pending' }, { $set: { status: 'received' } });
      }
    } else if (status === 'fitted') {
      updateDoc.labFittedDate = now;
      updateDoc.fulfillmentSource = 'stock';
    } else if (status === 'completed') {
      updateDoc.labCompletedDate = now;
    } else if (status === 'pending') {
      updateDoc.sentToWholesaler = false;
      updateDoc.wholesalerOrderDate = null;
      updateDoc.fulfillmentSource = 'ordered';
      // Drop the purchase lines its send logged, or sending again would count them twice.
      const keys = purchaseKeys(cleanIds);
      for (let i = 0; i < keys.length; i += 30) {
        await PurchaseEntry.deleteMany({ importedFrom: { $in: keys.slice(i, i + 30) }, status: 'pending' });
      }
      invalidateInvoiceLookupCache();
    } else if (status === 'sent') {
      updateDoc.sentToWholesaler = true;
      updateDoc.wholesalerOrderDate = now;
    }

    const updateRes = await InvoiceItem.updateMany(
      { _id: { $in: cleanIds } },
      { $set: updateDoc },
    );

    res.json({ updatedCount: updateRes.modifiedCount, status, updatedAt: now });
  } catch (error) {
    next(error);
  }
};

// ── DELETE /api/wholesaler-queue/:id or DELETE /api/wholesaler-queue ──────────
export const deleteLabOrder = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const id = req.params.id || (req.body as any)?.id;
    const ids: string[] = req.body?.ids || (id ? [id] : []);

    if (ids.length === 0) {
      res.status(400).json({ message: 'Item ID or ids array is required.' });
      return;
    }

    const objectIds = ids.map((i) => String(i));

    // Find if any invoices reference these items
    const linkedInvoices = await Invoice.find({ items: { $in: objectIds } }).lean();
    const linkedItemIds = new Set<string>();
    for (const inv of linkedInvoices) {
      for (const itemRef of inv.items) {
        linkedItemIds.add((itemRef._id || itemRef).toString());
      }
    }

    // Direct items (not on any invoice) can be safely deleted
    const directIds = objectIds.filter((objId) => !linkedItemIds.has(objId.toString()));
    // Invoiced items get cancelled / removed from wholesale queue
    const invoicedIds = objectIds.filter((objId) => linkedItemIds.has(objId.toString()));

    if (directIds.length > 0) {
      await InvoiceItem.deleteMany({ _id: { $in: directIds } });
    }

    if (invoicedIds.length > 0) {
      await InvoiceItem.updateMany(
        { _id: { $in: invoicedIds } },
        {
          $set: {
            labStatus: 'cancelled',
            fulfillmentSource: 'stock',
            sentToWholesaler: false,
          },
        },
      );
    }

    res.json({
      success: true,
      deletedCount: directIds.length,
      cancelledCount: invoicedIds.length,
      total: ids.length,
    });
  } catch (error) {
    next(error);
  }
};

// ── PATCH /api/wholesaler-queue/item/:id ──────────────────────────────────────
// Corrects a lens job: the lens, its powers, quantity, order day, supplier and cost. Its purchase lines follow,
// so what the shop bought says the same as what was ordered.
const LENS_TEXT = ['lensType', 'lensMaterial', 'lensCoating', 'lensColor', 'lensCompany'] as const;
const POWERS = ['rightSpherical', 'rightCylinder', 'rightAxis', 'rightAddition', 'leftSpherical', 'leftCylinder', 'leftAxis', 'leftAddition'] as const;

export const updateLabOrderItem = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const id = String(req.params.id);
    const body = req.body ?? {};
    const bad = (message: string) => void res.status(400).json({ message });

    for (const k of POWERS) if (k in body && body[k] !== null && !Number.isFinite(body[k])) return bad('Powers must be numbers.');
    if (body.quantity !== undefined && !(typeof body.quantity === 'number' && body.quantity > 0)) return bad('Quantity must be more than 0.');
    if (body.costPerPair != null && !(typeof body.costPerPair === 'number' && body.costPerPair >= 0)) return bad('Cost must be a number.');
    const orderedAt = body.wholesalerOrderDate ? new Date(body.wholesalerOrderDate) : undefined;
    if (orderedAt && Number.isNaN(orderedAt.getTime())) return bad('The order date is not a date.');
    if (body.costPerPair !== undefined && req.user?.role !== 'admin') return void res.status(403).json({ message: 'Only the owner can change a cost.' });

    const item = await InvoiceItem.findById(id);
    if (!item) {
      res.status(404).json({ message: 'Lab order item not found' });
      return;
    }

    for (const k of LENS_TEXT) if (body[k] !== undefined) item[k] = body[k];
    if (POWERS.some((k) => k in body)) {
      // What each eye had, typed out, so changing one eye never copies it to the other.
      const { right, left } = resolveEyes(item);
      Object.assign(item, {
        rightSpherical: right.sph, rightCylinder: right.cyl, rightAxis: right.axis, rightAddition: right.add,
        leftSpherical: left.sph, leftCylinder: left.cyl, leftAxis: left.axis, leftAddition: left.add,
        isSameNumber: false,
      });
      for (const k of POWERS) if (k in body) item[k] = body[k];
    }
    if (body.quantity !== undefined) item.quantity = body.quantity;
    if (orderedAt) item.wholesalerOrderDate = orderedAt;
    await item.save();

    const lines = await PurchaseEntry.find({ importedFrom: { $in: purchaseKeys([id]) } }).lean();
    const pair = body.costPerPair as number | null | undefined;
    const money = {
      ...(body.supplier !== undefined ? { supplier: String(body.supplier ?? '').trim() || null } : {}),
      ...(pair !== undefined ? { costPerPair: pair, unitCost: pair === null ? null : Math.round(pair * 50) / 100 } : {}),
    };
    const came = ['received', 'fitted', 'completed'].includes(String(item.labStatus));
    // An order not sent yet gets its purchase lines when it is sent.
    if (lines.length === 0 && (came || item.sentToWholesaler) && Object.values(money).some((v) => v !== null)) {
      const [stored, invoice] = await Promise.all([InvoiceItem.findById(id).lean(), Invoice.findOne({ items: id }).lean()]);
      const when = item.wholesalerOrderDate ?? item.createdAt ?? new Date();
      await PurchaseEntry.insertMany(purchaseLinesFor({ ...(stored as any), _id: id }, invoice, new Date(when)).map((l) => ({ ...l, ...money, status: came ? 'received' : 'pending' })));
    }
    for (const line of lines as any[]) {
      const { right, left } = resolveEyes(item);
      const eye = line.eye === 'left' ? left : line.eye === 'right' ? right : right.sph !== null ? right : left;
      await PurchaseEntry.updateMany(
        { _id: { $in: [String(line._id)] } },
        {
          $set: {
            ...money,
            lensType: item.lensType ?? null, material: item.lensMaterial ?? null, coating: item.lensCoating ?? null, color: item.lensColor || 'White',
            ...(POWERS.some((k) => k in body) ? { sph: eye.sph, cyl: eye.cyl ?? 0, add: eye.add } : {}),
            ...(body.quantity !== undefined ? { qty: body.quantity } : {}),
            ...(orderedAt ? { wholesalerOrderDate: orderedAt, purchaseDate: orderedAt } : {}),
          },
        },
      );
    }
    invalidateInvoiceLookupCache();

    res.json({ success: true, item });
  } catch (error) {
    next(error);
  }
};
