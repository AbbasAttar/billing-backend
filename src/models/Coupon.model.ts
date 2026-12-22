import { createFirestoreModel, BaseDoc } from '../lib/firestoreModel';

export type CouponStatus = 'issued' | 'redeemed' | 'cancelled';
export type CouponKind = 'amount' | 'tester';

/** What a bill must contain for the coupon to apply. */
export interface CouponTarget {
  /** Offers made on a call: good on any item. */
  any?: boolean;
  /** The bill must come to at least this much. */
  minBill?: number | null;
  /** Same fragrance (refill offers). Missing on new-arrival testers: any full-size fragrance qualifies. */
  fragranceId?: string | null;
  /** Same grade / size option, when the product has options. */
  grade?: string | null;
  /** Attar sold by the tola: at least this many tola (1 = a 12 ml bottle). */
  minTola?: number | null;
}

/**
 * A one-time follow-up offer sent to one customer on WhatsApp. The document id is the code itself
 * (AOH-K7M2), so checking a code is a single read. Redeemed inside the bill's own transaction.
 */
export interface ICoupon extends BaseDoc {
  code: string;
  customer: string;
  customerName: string;
  phone?: string;
  recallType: string;
  kind: CouponKind;
  /** Rupees off the bill (0 for a tester offer). */
  amount: number;
  /** Plain words for the bill and the counter, e.g. "₹60 off Gulab attar 12 ml". */
  label: string;
  target: CouponTarget;
  /** Product the offer is about, for the message and the report. */
  productName?: string;
  productType?: string;
  sizeLabel?: string;
  /** Today's price of that size when the coupon was made. */
  basePrice?: number;
  /** New arrival given as the tester (tester offers). */
  testerName?: string;
  message: string;
  issuedAt: Date;
  expiresAt: Date;
  sentAt?: Date | null;
  status: CouponStatus;
  redeemedInvoice?: string | null;
  redeemedInvoiceNumber?: string | null;
  redeemedAt?: Date | null;
  redeemedBy?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export const Coupon = createFirestoreModel<ICoupon>('coupons');
