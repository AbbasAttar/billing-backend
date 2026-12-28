import { Request, Response, NextFunction } from 'express';
import { Coupon, ICoupon } from '../models/Coupon.model';
import { activeCoupons, CouponError, couponProblem, couponTexts, isActive, issueCallOffer, issueCoupon, normalizeCode } from '../services/coupons';
import { invalidateRecallCache } from '../services/recallEngine';

const waLink = (phone: string | undefined, text: string) => {
  const digits = String(phone ?? '').replace(/\D/g, '');
  const to = digits.length === 10 ? `91${digits}` : digits;
  return `https://api.whatsapp.com/send?phone=${to}&text=${encodeURIComponent(text)}`;
};

const view = (c: ICoupon) => ({ ...c, active: isActive(c), texts: couponTexts(c), waLink: waLink(c.phone, c.message) });

function fail(error: unknown, res: Response, next: NextFunction) {
  if (error instanceof CouponError) {
    res.status(error.status).json({ message: error.message });
    return;
  }
  next(error);
}

/** POST /coupons/issue { customerId, kind: "refill" | "new", recallType, testerId? } */
export const issue = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { customerId, kind, recallType, testerId } = req.body ?? {};
    if (!customerId || !['refill', 'new'].includes(kind)) {
      res.status(400).json({ message: 'customerId and kind (refill or new) are required.' });
      return;
    }
    const c = await issueCoupon(String(customerId), kind, String(recallType || (kind === 'refill' ? 'fragrance_refill' : 'fragrance_new')), testerId);
    res.status(201).json(view(c));
  } catch (e) {
    fail(e, res, next);
  }
};

/** POST /coupons/offer { customerId, amount, days, minBill? } — an offer given on a call (owner only). */
export const offer = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.body?.customerId) {
      res.status(400).json({ message: 'customerId is required.' });
      return;
    }
    res.status(201).json(view(await issueCallOffer(String(req.body.customerId), req.body)));
  } catch (e) {
    fail(e, res, next);
  }
};

/** POST /coupons/:code/sent — staff opened WhatsApp with it. */
export const markSent = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const code = normalizeCode(req.params.code);
    const c: any = await Coupon.findById(code).lean();
    if (!c) {
      res.status(404).json({ message: 'Code not found.' });
      return;
    }
    if (!c.sentAt) await Coupon.findByIdAndUpdate(code, { sentAt: new Date() }, { returnDoc: false });
    invalidateRecallCache();
    res.json({ success: true });
  } catch (e) {
    next(e);
  }
};

/** GET /coupons/customer/:id — codes waiting to be used, for the bill screen. */
export const forCustomer = async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json((await activeCoupons(String(req.params.id))).map(view));
  } catch (e) {
    next(e);
  }
};

/** POST /coupons/check { code, customerId, items } — would this code work on this bill? */
export const check = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const code = normalizeCode(req.body?.code);
    const c = (await Coupon.findById(code).lean()) as ICoupon | null;
    if (!c) {
      res.status(404).json({ message: `No coupon ${code || ''} found. Check the code.`.replace('  ', ' ') });
      return;
    }
    const problem = couponProblem(c, req.body?.customerId, Array.isArray(req.body?.items) ? req.body.items : []);
    if (problem) {
      res.status(400).json({ message: problem });
      return;
    }
    res.json(view(c));
  } catch (e) {
    next(e);
  }
};

/** GET /coupons — report (admin): every code from the last 90 days with totals. */
export const report = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const since = new Date(Date.now() - 90 * 86_400_000);
    const all = ((await Coupon.find({}).lean()) as ICoupon[])
      .filter((c) => new Date(c.issuedAt).getTime() >= since.getTime())
      .sort((a, b) => new Date(b.issuedAt).getTime() - new Date(a.issuedAt).getTime());
    const used = all.filter((c) => c.status === 'redeemed');
    res.json({
      summary: {
        issued: all.length,
        sent: all.filter((c) => c.sentAt).length,
        redeemed: used.length,
        open: all.filter((c) => isActive(c)).length,
        givenAway: used.reduce((s, c) => s + (c.amount || 0), 0),
      },
      coupons: all.map(view),
    });
  } catch (e) {
    next(e);
  }
};
