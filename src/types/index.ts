export interface CreateFrameItemInput {
  type: 'frame';
  frame?: string;
  quantity: number;
  price: number;
  costPrice?: number;
  frameVariantLabel?: string;
  /** Attributes tagged at the counter (see services/frameAttributes.ts); fill or override the frame record's. */
  frameAttrs?: Record<string, unknown>;
  lensBrand?: string;
  name?: string;
}

export interface CreateFragranceItemInput {
  type: 'fragrance';
  fragrance?: string;
  quantity: number;
  price: number;
  costPrice?: number;
  fragranceGrade?: string;
}

export interface CreateWholesaleItemInput {
  type: 'wholesale';
  wholesaleItem?: string;
  /** Snapshot of the item name / unit at billing time, so old bills read the same after edits. */
  itemName?: string;
  unit?: string;
  quantity: number;
  price: number;
  costPrice?: number;
}

export interface CreateContactLensItemInput {
  type: 'contactLens';
  contactLens?: string;
  /** Snapshot of the name (with the eye power) at billing time. */
  itemName?: string;
  unit?: string;
  /** Eye power written for this box, e.g. "RE -2.00, LE -1.75". */
  contactPower?: string;
  quantity: number;
  price: number;
  costPrice?: number;
}

export interface CreateOpticalLensItemInput {
  type: "opticalLens";
  eye?: "left" | "right" | "both";
  // Lens catalogue fields (new)
  lensBrand?: string;
  lensName?: string;
  lensCategory?: string;
  lensIndex?: string;
  lensCoating?: string;
  lensMaterial?: string;
  lensColor?: string;
  // Existing fields
  opticalLens?: string;
  prescription?: string;
  userName?: string;
  lensLabel?: string;
  spherical?: number | null;
  cylinder?: number | null;
  axis?: number | null;
  addition?: number | null;
  rightEyeNumber?: string | null;
  leftEyeNumber?: string | null;
  lensCompany?: string | null;
  lensType?: string | null;
  isSameNumber?: boolean;
  // Structured prescription fields
  rightSpherical?: number | null;
  rightCylinder?: number | null;
  rightAxis?: number | null;
  rightAddition?: number | null;
  leftSpherical?: number | null;
  leftCylinder?: number | null;
  leftAxis?: number | null;
  leftAddition?: number | null;
  // Fulfillment tracking
  fulfillmentSource?: 'stock' | 'ordered' | 'local' | 'unfulfilled';
  requestedQty?: number | null;
  fulfilledQty?: number | null;
  quantity: number;
  price: number;
  costPrice?: number;
}

export type CreateInvoiceItemInput =
  | CreateFrameItemInput
  | CreateFragranceItemInput
  | CreateWholesaleItemInput
  | CreateContactLensItemInput
  | CreateOpticalLensItemInput;

export interface CreateInvoiceInput {
  /** Handing over: `done` when the customer takes everything now, `waiting` with the day promised otherwise. */
  pickup?: { state?: string; promisedDay?: string | null };
  customer?: string;          // ObjectId if existing customer
  customerName?: string;
  customerAddress?: string;
  customerMobile?: string;
  acquisitionSource?:
    | 'google_maps'
    | 'instagram'
    | 'whatsapp'
    | 'referral'
    | 'doctor_rx'
    | 'walk_by'
    | 'flyers'
    | 'repeat'
    | 'other';
  /** Made by the screen; the bill gets this id, so sending it twice makes one bill. */
  clientBillId?: string;
  /** The bill was written without internet: find the customer by this mobile number first. */
  matchMobile?: boolean;
  packagingCost?: number;
  paymentProcessingFee?: number;
  items: CreateInvoiceItemInput[];
  initialPayment?: number;    // optional upfront payment recorded at creation time
  initialPayments?: Array<{
    date?: string;
    amount: number;
    method: 'cash' | 'online';
  }>;
  discount?: number;          // optional discount in rupees (default 0)
  couponCode?: string;        // follow-up coupon (AOH-K7M2); its amount is part of discount
  billDate?: string;          // ISO date string (default: today)
  /** Items the customer brings back from earlier bills, credited against this bill. */
  returns?: Array<{
    invoiceItem: string;      // InvoiceItem id on the earlier bill
    invoice?: string;         // that earlier bill's id (older lines have no link back to it)
    quantity?: number;        // default 1
    amount?: number;          // credit in rupees; default and maximum = what was paid for those pieces
    label?: string;           // shown on the bill, e.g. "Ray-Ban RB2140 frame"
  }>;
}

export type ExpenseCategory =
  | 'rent'
  | 'salary'
  | 'utilities'
  | 'stock'
  | 'maintenance'
  | 'transport'
  | 'marketing'
  | 'miscellaneous'
  | 'vendor_order'
  | 'home_expense';

export type PaymentMethod = 'cash' | 'upi' | 'card' | 'bank_transfer';

export interface IExpenseDto {
  _id: string;
  date: string;
  amount: number;
  category: ExpenseCategory;
  note?: string;
  vendorName?: string;
  paymentMethod: PaymentMethod;
  isVoid: boolean;
  voidReason?: string;
  createdAt: string;
}

export interface IExpenseSummaryDto {
  totalExpenses: number;
  byCategory: Record<ExpenseCategory, number>;
  byPaymentMethod: Record<PaymentMethod, number>;
  count: number;
}

export interface IPendingInvoiceDto {
  invoiceId: string;
  billDate: string;
  customer: { _id: string; name: string; mobileNumber: string };
  total: number;
  paid: number;
  balance: number;
  daysPending: number;
  agingBucket: '0-7' | '8-30' | '31-60' | '61-90' | '90+';
  lastPayment: { date: string; amount: number; method: 'cash' | 'online' } | null;
}

export interface IGivenPaymentDto {
  invoiceId: string;
  customer: { _id: string; name: string; mobileNumber: string };
  paymentDate: string;
  amount: number;
  invoiceTotal: number;
  isClearing: boolean;
  method: 'cash' | 'online';
}

export interface DemandLogInput {
  requestedQty: number;
  lensType?: string | null;
  lensMaterial?: string | null;
  lensCoating?: string | null;
  lensColor?: string | null;
  lensCompany?: string | null;
  lensLabel?: string | null;
  customerName?: string | null;
  rightSpherical?: number | null;
  rightCylinder?: number | null;
  rightAxis?: number | null;
  rightAddition?: number | null;
  leftSpherical?: number | null;
  leftCylinder?: number | null;
  leftAxis?: number | null;
  leftAddition?: number | null;
}
