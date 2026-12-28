import { BillFeedback } from '../models/BillFeedback.model';
import { Customer } from '../models/Customer.model';
import { Invoice } from '../models/Invoice.model';
import { activeCoupons, couponTexts } from './coupons';

const iso = (v: any): string | null => (v ? new Date(v?.toDate?.() ?? v).toISOString() : null);

/** What the caller needs once the phone is down: offers still open, and whether to ask for a Google review. */
export async function afterCall(customerId: string) {
  const [customer, offers, bills]: [any, Awaited<ReturnType<typeof activeCoupons>>, any[]] = await Promise.all([
    Customer.findById(customerId).lean() as any,
    activeCoupons(customerId),
    Invoice.find({ customer: customerId }).sort({ billDate: -1 }).limit(1).lean() as any,
  ]);
  if (!customer) throw Object.assign(new Error('Customer not found.'), { statusCode: 404 });
  const last = bills[0];
  const feedback: any = last ? await BillFeedback.findById(String(last._id)).lean() : null;
  return {
    offers: offers.map((c) => ({ code: c.code, label: c.label, amount: c.amount, expiresAt: iso(c.expiresAt), message: c.message, texts: couponTexts(c) })),
    lastBill: last ? { id: String(last._id), number: last.invoiceNumber ?? null, date: iso(last.billDate ?? last.createdAt) } : null,
    reviewAskedAt: iso(customer.reviewAskedAt),
    /** They already went on to Google from their last bill. */
    reviewed: !!feedback?.googleClickedAt,
  };
}

export async function markReviewAsked(customerId: string) {
  const saved = await Customer.findByIdAndUpdate(customerId, { $set: { reviewAskedAt: new Date() } }, { new: true });
  if (!saved) throw Object.assign(new Error('Customer not found.'), { statusCode: 404 });
  return { success: true };
}
