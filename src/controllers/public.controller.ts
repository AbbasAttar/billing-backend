import { getTopAttars } from '../services/topAttars';
import { fetchGoogleRating } from '../services/googleRating.service';
import { BLOG_EVENTS, BLOG_SOURCES, isLive, recordBlogEvent } from '../services/blogStats';
import { Request, Response, NextFunction } from 'express';
import {
  listPublicProducts,
  findPublicProductBySlug,
  getCategoryTree,
  searchAll,
  getHomepageData,
  getStoreInfo,
  incrementViewCount,
  PublicProductQuery,
} from '../services/publicCatalog.service';
import { pickBestRule } from '../services/lensRuleMatch';
import { fetchInstagramFeed, refreshInstagramToken, invalidateInstagramCache } from '../services/instagram.service';

const TOKEN_REFRESH_EVERY_MS = 7 * 24 * 60 * 60 * 1000;
import { getRecentSales } from '../services/recentSales';
import { SiteSetting } from '../models/SiteSetting.model';
import { BlogPost } from '../models/BlogPost.model';
import { OpticalLens } from '../models/OpticalLens.model';
import { LensPricing } from '../models/LensPricing.model';
import { Coating } from '../models/Coating.model';
import { Order } from '../models/Order.model';
import { Fragrance } from '../models/Fragrance.model';
import { Frame } from '../models/Frame.model';
import { FrameColor } from '../models/FrameColor.model';
import { Customer } from '../models/Customer.model';
import { Invoice } from '../models/Invoice.model';
import { User } from '../models/User.model';
import { env } from '../config/env';
import { customerPhoneFrom, customerOwns } from '../middleware/auth';

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function toInt(v: unknown, fallback?: number): number | undefined {
  if (v == null || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export const getProducts = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q: PublicProductQuery = {
      category: req.query.category as any,
      q: (req.query.q as string) || undefined,
      tag: (req.query.tag as string) || undefined,
      gender: (req.query.gender as string) || undefined,
      shape: (req.query.shape as string) || undefined,
      material: (req.query.material as string) || undefined,
      color: (req.query.color as string) || undefined,
      family: (req.query.family as string) || undefined,
      longevity: (req.query.longevity as string) || undefined,
      priceMin: toInt(req.query.priceMin),
      priceMax: toInt(req.query.priceMax),
      sort: (req.query.sort as any) || undefined,
      page: toInt(req.query.page, 1),
      limit: toInt(req.query.limit, 24),
    };
    const result = await listPublicProducts(q);
    res.json({ success: true, data: result.items, meta: result.meta });
  } catch (err) {
    next(err);
  }
};

export const getProductBySlug = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { category, slug } = req.params as { category: string; slug: string };
    const result = await findPublicProductBySlug(category, slug);
    if (!result) {
      res.status(404).json({ success: false, message: 'Product not found' });
      return;
    }
    // fire-and-forget view count bump
    incrementViewCount(result.kind, result.product.id);

    // include long description + specs for detail view
    const { raw } = result;
    const detail = {
      ...result.product,
      longDescription: (raw as any).web?.longDescription,
      seo: (raw as any).web?.seo,
      specs: buildSpecs(raw, result.kind),
      colors: result.product.colors,
      frameVariants: result.product.frameVariants,
    };
    res.json({ success: true, data: detail });
  } catch (err) {
    next(err);
  }
};

function buildSpecs(raw: any, kind: 'frame' | 'lens' | 'fragrance') {
  if (kind === 'frame') {
    return {
      brand: raw.companyName,
      type: raw.type,
      shape: raw.web?.shape,
      material: raw.web?.material,
      color: raw.web?.color,
      gender: raw.web?.gender,
    };
  }
  if (kind === 'lens') {
    // contact lens (has lensType) vs optical lens (has category/index)
    if (raw.lensType) {
      return {
        brand: raw.brand,
        lensType: raw.lensType,
        packSize: raw.packSize,
        baseCurve: raw.baseCurve,
        diameter: raw.diameter,
        color: raw.web?.color,
      };
    }
    return {
      brand: raw.brand,
      category: raw.category,
      index: raw.index,
      coating: raw.coating,
    };
  }
  // Public scent details only: the selling line and "similar to" stay internal.
  return {
    brand: raw.companyName,
    type: raw.type,
    family: raw.web?.fragranceFamily,
    longevity: raw.web?.longevity,
    gender: raw.gender,
    topNotes: raw.scent?.top,
    heartNotes: raw.scent?.heart,
    baseNotes: raw.scent?.base,
    projection: raw.scent?.projection,
    seasons: raw.scent?.seasons,
    occasions: raw.scent?.occasions,
  };
}

export const getCategories = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const tree = await getCategoryTree();
    res.json({ success: true, data: tree });
  } catch (err) {
    next(err);
  }
};

export const searchPublic = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = (req.query.q as string) || '';
    const results = await searchAll(q);
    res.json({ success: true, data: results });
  } catch (err) {
    next(err);
  }
};

export const getHomepage = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await getHomepageData();
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const getBlogList = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const filter: any = { isPublished: true };
    const cat = req.query.category as string | undefined;
    if (cat && ['optical', 'fragrance'].includes(cat)) filter.category = cat;
    const all = await BlogPost.find(filter)
      .select('-content')
      .sort({ publishedAt: -1 })
      .lean();
    // An article dated in the future waits for its day.
    const posts = all.filter((p: any) => isLive(p));
    res.json({ success: true, data: posts, meta: { total: posts.length } });
  } catch (err) {
    next(err);
  }
};

export const getBlogBySlug = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const post = await BlogPost.findOne({ slug: req.params.slug, isPublished: true }).lean();
    if (!post || !isLive(post as any)) { res.status(404).json({ success: false, message: 'Blog post not found' }); return; }
    res.json({ success: true, data: post });
  } catch (err) {
    next(err);
  }
};

/** POST /public/blog/:slug/event { type, from } — sent by the reader's browser, so crawlers and link previews are not counted. */
export const postBlogEvent = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { type, from } = req.body ?? {};
    if (!BLOG_EVENTS.includes(type)) { res.status(400).json({ success: false, message: 'Unknown event' }); return; }
    const counted = await recordBlogEvent(String(req.params.slug), type, BLOG_SOURCES.includes(from) ? from : 'other');
    if (!counted) { res.status(404).json({ success: false, message: 'Blog post not found' }); return; }
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
};

/** The shop's live Google Maps rating. `no-store`: Google does not allow the rating to be cached. */
export const getGoogleRating = async (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    res.json({ success: true, data: await fetchGoogleRating() });
  } catch (error) {
    console.error('[Google rating]', error instanceof Error ? error.message : error);
    res.status(503).json({ success: false, message: 'Rating not available right now' });
  }
};

export const getStore = async (_req: Request, res: Response) => {
  res.json({ success: true, data: getStoreInfo() });
};

/** The best-selling attars, best first; only their order. A failure only hides the section. */
export const getTopAttarsList = async (_req: Request, res: Response) => {
  try {
    res.json({ success: true, data: await getTopAttars() });
  } catch (err) {
    console.error('[top attars]', (err as Error).message);
    res.set('Cache-Control', 'no-store').json({ success: true, data: [] });
  }
};

/** What was bought lately, without names, prices or counts. A failure only hides the section. */
export const getRecentSalesList = async (_req: Request, res: Response) => {
  try {
    res.json({ success: true, data: await getRecentSales() });
  } catch (err) {
    console.error('[recent sales]', (err as Error).message);
    res.set('Cache-Control', 'no-store').json({ success: true, data: [] });
  }
};

export const getInstagramPosts = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const [tokenDoc, limitDoc] = await Promise.all([
      SiteSetting.findOne({ key: 'instagram_access_token' }).lean(),
      SiteSetting.findOne({ key: 'instagram_limit' }).lean(),
    ]);
    const token = typeof tokenDoc?.value === 'string' ? tokenDoc.value.trim() : '';
    const limit = typeof limitDoc?.value === 'number' ? limitDoc.value : 6;

    if (!token) {
      res.json({ success: true, data: [] });
      return;
    }

    let activeToken = token;
    const refreshedAt = tokenDoc?.updatedAt ? new Date(tokenDoc.updatedAt).getTime() : 0;
    if (Date.now() - refreshedAt > TOKEN_REFRESH_EVERY_MS) {
      try {
        activeToken = await refreshInstagramToken(token);
        await SiteSetting.findOneAndUpdate(
          { key: 'instagram_access_token' },
          { $set: { value: activeToken } },
          { upsert: true, new: true }
        );
        invalidateInstagramCache();
      } catch (err) {
        // Token may still work for fetching even if refresh failed (e.g. <24h old) — carry on.
        console.warn('[instagram] token refresh failed:', (err as Error).message);
      }
    }

    try {
      const posts = await fetchInstagramFeed(activeToken, limit);
      res.json({ success: true, data: posts });
    } catch (err) {
      // Expired/revoked token must not 500 the homepage — storefront shows its follow-us fallback.
      console.error('[instagram] feed fetch failed:', (err as Error).message);
      res.json({ success: true, data: [] });
    }
  } catch (err) {
    next(err);
  }
};

export const getLensCatalog = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const filter: any = {};
    if (req.query.category) filter.category = req.query.category as string;
    const lenses = await OpticalLens.find(filter, { costPrice: 0, web: 0, __v: 0 })
      .sort({ category: 1, index: 1, brand: 1, name: 1 })
      .lean();
    res.json({ success: true, data: lenses });
  } catch (err) {
    next(err);
  }
};

export const getLensPricingLookup = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { lensType, material, coating, color, axisType = 'any', sph: qSph, cyl: qCyl, add: qAdd } =
      req.query as Record<string, string | undefined>;

    const sph = parseFloat(qSph ?? '');
    const cyl = parseFloat(qCyl ?? '');
    if (isNaN(sph) || isNaN(cyl)) {
      res.json({ success: true, data: null });
      return;
    }

    const hasAdd = qAdd !== undefined && qAdd !== '' && qAdd !== 'null';
    const addVal = hasAdd ? parseFloat(qAdd as string) : null;

    const candidates: any[] = await LensPricing.find({ lensType, material, coating, color }).lean();
    const best = pickBestRule(candidates, { sph, cyl, add: addVal, axisType });
    // Never expose cost to the public site.
    const entry = best ? (({ costPrice: _cost, ...rest }) => rest)(best) : null;

    res.json({ success: true, data: entry ?? null });
  } catch (err) {
    next(err);
  }
};

export const getPublicCoatings = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const coatings = await Coating.find({}, { name: 1, _id: 0 }).sort({ name: 1 }).lean();
    res.json({ success: true, data: coatings.map((c) => c.name) });
  } catch (err) {
    next(err);
  }
};

export const getPublicColors = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const colors = await FrameColor.find({}, { name: 1, hex: 1 }).sort({ name: 1 }).lean();
    res.json({ success: true, data: colors });
  } catch (err) {
    next(err);
  }
};

export const getMyOrders = async (req: Request, res: Response, next: NextFunction) => {
  try {
    let email = (req.query.email as string | undefined)?.toLowerCase().trim();
    let phone = (req.query.phone as string | undefined)?.trim();

    if (req.customerPhone) {
      // Trust only the session: its phone, plus the account's email if that email is verified.
      phone = req.customerPhone;
      const user = await User.findOne({ phone }, { email: 1, emailVerified: 1 }).lean() as any;
      email = user?.emailVerified && user.email ? String(user.email).toLowerCase() : undefined;
    } else if (req.customerEmail) {
      phone = undefined;
      email = req.customerEmail;
    } else if (env.CUSTOMER_AUTH_ENFORCE) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    } else {
      console.warn(`[AUTH] customer: no session token for ${req.method} ${req.path}`);
    }

    if (!email && !phone) {
      res.status(400).json({ success: false, message: 'email or phone required' });
      return;
    }

    // OR query so orders placed by either email or phone are always found
    const orClauses: Record<string, unknown>[] = [];
    if (email) orClauses.push({ customerEmail: { $regex: new RegExp(`^${escapeRegex(email)}$`, 'i') } });
    if (phone) orClauses.push({ customerPhone: phone });
    // Orders placed from this account with another number, such as a gift.
    if (req.customerPhone) orClauses.push({ accountPhone: req.customerPhone });
    const filter: Record<string, unknown> = orClauses.length === 1 ? orClauses[0] : { $or: orClauses };

    const orders = await Order.find(filter).sort({ createdAt: -1 }).limit(50).lean();

    // Collect lookup keys for items missing images
    const productIds: string[] = [];
    const slugs: string[] = [];
    const names: string[] = [];

    for (const order of orders) {
      for (const item of order.items as any[]) {
        if (item.image) continue;
        if (item.productId) productIds.push(item.productId);
        else if (item.slug) slugs.push(item.slug);
        else if (item.name) {
          // Strip variant suffix like " (3ml)", " (100ml)", " (Large)" etc.
          const base = item.name.replace(/\s*\([^)]*\)\s*$/, '').trim();
          if (base) names.push(base);
        }
      }
    }

    const imageMap = new Map<string, string>(); // key → image URL
    const imgProjection = { 'web.images': 1, 'web.slug': 1, name: 1, 'web.displayName': 1 };

    function extractPrimary(p: any, key: string) {
      if (!key) return;
      const imgs: any[] = p.web?.images ?? [];
      const url = (imgs.find((i: any) => i.isPrimary) ?? imgs[0])?.url;
      if (url) imageMap.set(key, url);
    }

    if (productIds.length > 0) {
      const [fs, fr, ls] = await Promise.all([
        Fragrance.find({ _id: { $in: productIds } }, imgProjection).lean(),
        Frame.find({ _id: { $in: productIds } }, imgProjection).lean(),
        OpticalLens.find({ _id: { $in: productIds } }, imgProjection).lean(),
      ]);
      for (const p of [...fs, ...fr, ...ls]) extractPrimary(p, (p._id as any).toString());
    }

    if (slugs.length > 0) {
      const [fs, fr, ls] = await Promise.all([
        Fragrance.find({ 'web.slug': { $in: slugs } }, imgProjection).lean(),
        Frame.find({ 'web.slug': { $in: slugs } }, imgProjection).lean(),
        OpticalLens.find({ 'web.slug': { $in: slugs } }, imgProjection).lean(),
      ]);
      for (const p of [...fs, ...fr, ...ls]) extractPrimary(p, (p as any).web?.slug);
    }

    if (names.length > 0) {
      const nameRegexes = names.map(n => new RegExp(`^${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i'));
      const nameFilter = { $or: [{ name: { $in: nameRegexes } }, { 'web.displayName': { $in: nameRegexes } }] };
      const [fs, fr, ls] = await Promise.all([
        Fragrance.find(nameFilter, imgProjection).lean(),
        Frame.find(nameFilter, imgProjection).lean(),
        OpticalLens.find(nameFilter, imgProjection).lean(),
      ]);
      for (const p of [...fs, ...fr, ...ls]) {
        const pName: string = (p as any).web?.displayName || (p as any).name || '';
        // Map every queried name that this product's name starts with
        for (const n of names) {
          if (pName.toLowerCase().startsWith(n.toLowerCase())) extractPrimary(p, n);
        }
      }
    }

    const enriched = orders.map(order => ({
      ...order,
      items: (order.items as any[]).map(item => {
        if (item.image) return item;
        const base = item.name ? item.name.replace(/\s*\([^)]*\)\s*$/, '').trim() : '';
        return {
          ...item,
          image: imageMap.get(item.productId) || imageMap.get(item.slug) || imageMap.get(base) || undefined,
        };
      }),
    }));

    res.json({ success: true, data: enriched });
  } catch (err) {
    next(err);
  }
};

export const getOrderById = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const order = await Order.findById(id).lean();
    if (!order) { res.status(404).json({ success: false, message: 'Order not found' }); return; }
    if (!customerOwns(req, res, order.customerPhone, { email: order.customerEmail, phone: order.accountPhone })) return;
    res.json({ success: true, data: order });
  } catch (err) {
    next(err);
  }
};

// GET /api/public/invoices/:id?phone=xxx
// Returns full in-store invoice detail with prescription info, verified by phone ownership.
// GET /api/public/pay/:id — what the WhatsApp "pay online" link needs, by invoice id alone.
// Only the invoice number and amounts: no name, phone or items, since anyone with the link can read it.
export const getInvoicePayInfo = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id ?? '');
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) {
      res.status(404).json({ success: false, message: 'Invoice not found' });
      return;
    }
    const invoice = await Invoice.findById(id).lean() as any;
    if (!invoice) {
      res.status(404).json({ success: false, message: 'Invoice not found' });
      return;
    }
    const paid = (invoice.payments ?? []).reduce(
      (s: number, p: any) => s + (Number(p.amount) || 0) + (Number(p.writeoff) || 0), 0
    );
    res.set('Cache-Control', 'no-store');
    res.json({
      success: true,
      data: {
        invoiceNumber: invoice.invoiceNumber ?? String(invoice._id).slice(-6),
        total: invoice.total ?? 0,
        balance: Math.max(0, Math.round(((invoice.total ?? 0) - paid) * 100) / 100),
      },
    });
  } catch (error) {
    next(error);
  }
};

export const getInvoiceById = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    // With CUSTOMER_AUTH_ENFORCE on only the session counts; a phone in the URL is not proof of ownership.
    const phone = env.CUSTOMER_AUTH_ENFORCE
      ? req.customerPhone
      : req.customerPhone ?? (req.query.phone as string | undefined)?.replace(/\D/g, '').trim();
    if (!phone) {
      // Previously an invoice could be read by id alone; ownership is now always checked.
      res.status(env.CUSTOMER_AUTH_ENFORCE ? 401 : 400).json({ success: false, message: env.CUSTOMER_AUTH_ENFORCE ? 'Authentication required' : 'phone required' });
      return;
    }

    const invoice = await Invoice.findById(id)
      .populate({
        path: 'items',
        populate: [
          { path: 'frame',       select: 'web.displayName name' },
          { path: 'opticalLens', select: 'web.displayName name' },
          { path: 'fragrance',   select: 'web.displayName name' },
        ],
      })
      .populate('customer', 'name mobileNumber address')
      .lean() as any;

    if (!invoice) { res.status(404).json({ success: false, message: 'Invoice not found' }); return; }

    // Verify phone ownership
    {
      const last10 = phone.slice(-10);
      const custPhone = (invoice.customer?.mobileNumber ?? '').replace(/\D/g, '').slice(-10);
      if (custPhone !== last10) {
        res.status(403).json({ success: false, message: 'Access denied' });
        return;
      }
    }

    const amountPaid = (invoice.payments ?? []).reduce(
      (s: number, p: any) => s + (p.amount ?? 0) + (p.writeoff ?? 0), 0
    );
    const balance = Math.max(0, invoice.total - amountPaid);

    const items = (invoice.items ?? []).map((it: any) => {
      const name =
        it.frame?.web?.displayName || it.frame?.name ||
        it.opticalLens?.web?.displayName || it.opticalLens?.name ||
        it.fragrance?.web?.displayName || it.fragrance?.name ||
        it.lensName || it.lensBrand || 'Item';

      const hasRx = it.rightSpherical != null || it.leftSpherical != null ||
                    it.rightEyeNumber || it.leftEyeNumber;

      return {
        name,
        quantity: it.quantity ?? 1,
        price:    it.price ?? 0,
        type:     it.frame ? 'frame' : it.opticalLens ? 'lens' : it.fragrance ? 'fragrance' : 'other',
        lensDetails: it.lensName
          ? [it.lensBrand, it.lensName, it.lensIndex, it.lensCoating].filter(Boolean).join(' ')
          : null,
        frameColor: it.frameVariantLabel ?? null,
        rx: hasRx ? {
          right: { sph: it.rightSpherical, cyl: it.rightCylinder, axis: it.rightAxis, add: it.rightAddition, legacy: it.rightEyeNumber },
          left:  { sph: it.leftSpherical,  cyl: it.leftCylinder,  axis: it.leftAxis,  add: it.leftAddition,  legacy: it.leftEyeNumber  },
        } : null,
      };
    });

    res.json({
      success: true,
      data: {
        _id:           invoice._id.toString(),
        invoiceNumber: invoice.invoiceNumber ?? null,
        billDate:      invoice.billDate,
        subtotal:      invoice.subtotal,
        discount:      invoice.discount,
        total:         invoice.total,
        amountPaid,
        balance,
        cleared:       balance <= 0,
        payments:      (invoice.payments ?? []).map((p: any) => ({
          date: p.date, amount: p.amount, method: p.method, writeoff: p.writeoff ?? 0,
        })),
        items,
        customer: { name: invoice.customer?.name ?? '', phone: invoice.customer?.mobileNumber ?? '' },
      },
    });
  } catch (err) {
    next(err);
  }
};

// GET /api/public/my-invoices?phone=9876543210
// Returns in-store billing invoices for a customer looked up by mobile number.
export const getMyInvoices = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const phone = customerPhoneFrom(req, res, req.query.phone);
    if (!phone) return;
    if (phone.length < 7) {
      res.status(400).json({ success: false, message: 'phone required' });
      return;
    }

    // Match last 10 digits to be lenient about country prefix
    const last10 = phone.slice(-10);
    const customer = await Customer.findOne({
      mobileNumber: { $regex: escapeRegex(last10), $options: 'i' },
    }).lean();

    if (!customer) {
      res.json({ success: true, data: [] });
      return;
    }

    const invoices = await Invoice.find({ customer: customer._id })
      .populate({
        path: 'items',
        populate: [
          { path: 'frame',       select: 'web.displayName name' },
          { path: 'opticalLens', select: 'web.displayName name' },
          { path: 'fragrance',   select: 'web.displayName name' },
        ],
      })
      .sort({ billDate: -1 })
      .limit(50)
      .lean();

    const data = invoices.map((inv: any) => {
      const amountPaid = (inv.payments ?? []).reduce(
        (s: number, p: any) => s + (p.amount ?? 0) + (p.writeoff ?? 0), 0
      );
      const balance = Math.max(0, inv.total - amountPaid);

      const itemSummaries = (inv.items ?? []).map((it: any) => {
        const name =
          it.frame?.web?.displayName || it.frame?.name ||
          it.opticalLens?.web?.displayName || it.opticalLens?.name ||
          it.fragrance?.web?.displayName || it.fragrance?.name ||
          it.lensName || it.lensBrand ||
          'Item';
        return { name, quantity: it.quantity ?? 1, price: it.price ?? 0 };
      });

      return {
        _id:           inv._id.toString(),
        invoiceNumber: inv.invoiceNumber ?? null,
        billDate:      inv.billDate,
        subtotal:      inv.subtotal,
        discount:      inv.discount,
        total:         inv.total,
        amountPaid,
        balance,
        cleared:       balance <= 0,
        items:         itemSummaries,
      };
    });

    res.json({ success: true, data, customer: { name: customer.name } });
  } catch (err) {
    next(err);
  }
};
