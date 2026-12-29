import { Request, Response, NextFunction } from 'express';
import { env } from '../config/env';
import { Order } from '../models/Order.model';
import { findPublicProductBySlug } from '../services/publicCatalog.service';
import { canPayOnline, newOrderNo, priceOrder, readContact, readItems } from '../services/webOrder';
import { sendOrderAlert } from '../services/fcm';
import { createRazorpayOrder } from '../services/razorpay';

const payReady = () => canPayOnline(env.RAZORPAY_KEY_ID, env.RAZORPAY_KEY_SECRET);

// ── GET /api/public/checkout ─────────────────────────────────────────────────
export const getCheckoutOptions = (_req: Request, res: Response) => {
  res.set('Cache-Control', 'no-store').json({ success: true, data: { payOnline: payReady() } });
};

// ── POST /api/public/order  { items, name, phone, delivery, address…, pay } ──
// Saves the order first, so the shop can call even when the payment is never finished.
export const placeWebOrder = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // A box people cannot see; only robots fill it.
    if (req.body?.website) { res.json({ success: true, data: { orderNo: newOrderNo(), total: 0 } }); return; }

    const read = readContact(req.body);
    if ('problem' in read) { res.status(400).json({ message: read.problem, field: read.field }); return; }
    const { contact } = read;

    const wanted = readItems(req.body?.items);
    const found = await Promise.all(wanted.map((w) => findPublicProductBySlug('fragrances', w.slug)));
    const priced = priceOrder(wanted, found.map((f) => (f?.product as any) ?? null), contact.delivery);
    if (!priced) { res.status(409).json({ message: 'Something in your order is not available any more. Please choose it again.' }); return; }

    const orderNo = newOrderNo();
    const online = req.body?.pay === 'online' && payReady();
    const rzpId = online ? await createRazorpayOrder(priced.total, orderNo) : null;
    if (online && !rzpId) { res.status(502).json({ message: 'Online payment is not working right now. Choose "Pay later" and we will call you.' }); return; }

    await Order.create({
      orderNo,
      razorpayOrderId: rzpId ?? orderNo,
      payMode: online ? 'online' : 'later',
      status: 'pending',
      customerName: contact.name,
      customerPhone: contact.phone,
      // The account comes from the sign-in, never from the form, because it decides who can see the order.
      ...(req.customerEmail ? { customerEmail: req.customerEmail } : {}),
      ...(req.customerPhone ? { accountPhone: req.customerPhone } : {}),
      delivery: contact.delivery,
      ...(contact.delivery === 'home' ? { address: contact.address, city: contact.city, state: contact.state, pincode: contact.pincode } : {}),
      ...priced,
      lensQuotePending: false,
      tokenAmount: 0,
      balancePaid: false,
    } as any);
    await sendOrderAlert(online ? 'started' : 'new', { customerName: contact.name, customerPhone: contact.phone, total: priced.total, items: priced.items });

    res.status(201).json({
      success: true,
      data: { orderNo, total: priced.total, payment: rzpId ? { orderId: rzpId, keyId: env.RAZORPAY_KEY_ID, amount: Math.round(priced.total * 100) } : null },
    });
  } catch (err) {
    next(err);
  }
};
