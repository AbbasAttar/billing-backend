import { createFirestoreModel, BaseDoc } from '../lib/firestoreModel';

/** A statement can only be raised once the priced, unbilled jobs add up to this much. */
export const MIN_FITTING_STATEMENT_TOTAL = 4000;

/** Snapshot of a job as it appears on the optician's statement (no cost/margin split). */
export interface FittingStatementLine {
  job: string;
  date: Date;
  patientName?: string;
  lensSpec: string;
  eye?: 'both' | 'right' | 'left';
  frameType?: string | null;
  reRx?: string;
  leRx?: string;
  quantity: number;
  lensAmount: number;
  fittingCharge: number;
  total: number;
}

/** One amount received from the optician against a statement. */
export interface FittingPayment {
  /** Made by the screen, so the same press can never be saved twice. */
  id: string;
  amount: number;
  method: string;
  date: Date;
  note?: string | null;
}

/** Statement (invoice) sent to an optician for a batch of fitting jobs, settled in one payment. */
export interface IFittingStatement extends BaseDoc {
  number: string;
  seq: number;
  party: string | any;
  partyName: string;
  partyPhone?: string;
  issuedAt: Date;
  lines: FittingStatementLine[];
  total: number;
  status: 'unpaid' | 'paid';
  paidAt?: Date | null;
  paymentMethod?: string;
  paymentNote?: string;
  /** Money received so far. Statements paid before part payments existed have none; see `receivedOn`. */
  payments?: FittingPayment[];
  sentAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

/** Money received on a statement. One marked paid in the old way counts as fully received. */
export const receivedOn = (s: Pick<IFittingStatement, 'total' | 'status' | 'payments'>): number =>
  s.payments?.length ? s.payments.reduce((t, p) => t + (p.amount || 0), 0) : s.status === 'paid' ? s.total || 0 : 0;

/** What the optician still has to pay on it. */
export const leftOn = (s: Pick<IFittingStatement, 'total' | 'status' | 'payments'>): number =>
  s.status === 'paid' ? 0 : Math.max(0, (s.total || 0) - receivedOn(s));

export const FittingStatement = createFirestoreModel<IFittingStatement>('fittingstatements', { mirror: true });
