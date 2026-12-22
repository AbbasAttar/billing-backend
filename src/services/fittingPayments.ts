import { runModelTransaction } from '../lib/firestoreModel';
import { FittingStatement, leftOn, receivedOn, type FittingPayment, type IFittingStatement } from '../models/FittingStatement.model';

const fail = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const METHODS = ['cash', 'upi', 'bank_transfer', 'cheque'];
const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;

/** Changes the money on one statement; the status always follows from the payments. */
async function change(id: string, next: (s: IFittingStatement, payments: FittingPayment[]) => FittingPayment[] | null) {
  return runModelTransaction(async (t) => {
    const s = (await t.get(FittingStatement as any, id)) as IFittingStatement | null;
    if (!s) throw fail(404, 'Statement not found.');
    // Paid the old way: turn that into a payment first, so taking one off or adding one starts from the truth.
    const now: FittingPayment[] = s.payments?.length
      ? s.payments
      : s.status === 'paid'
        ? [{ id: 'first', amount: s.total, method: s.paymentMethod || 'cash', date: s.paidAt ?? s.issuedAt, note: s.paymentNote || null }]
        : [];
    const payments = next(s, now);
    if (!payments) return s;
    const last = payments[payments.length - 1];
    const paid = payments.length > 0 && receivedOn({ ...s, payments }) >= s.total;
    const set = {
      payments,
      status: paid ? 'paid' : 'unpaid',
      paidAt: paid ? last.date : null,
      paymentMethod: last?.method ?? null,
      paymentNote: last?.note ?? null,
    };
    await t.update(FittingStatement as any, id, { $set: set }, s as any);
    return { ...s, ...set };
  });
}

export function addFittingPayment(id: string, body: any) {
  const amount = Math.round(Number(body?.amount) * 100) / 100;
  if (!(amount > 0)) throw fail(400, 'Type the amount received.');
  const key = String(body?.id ?? '').slice(0, 60);
  if (!key) throw fail(400, 'The payment needs an id.');
  const method = METHODS.includes(body?.method) ? body.method : 'cash';
  const date = body?.date ? new Date(body.date) : new Date();
  if (Number.isNaN(date.getTime())) throw fail(400, 'Check the date.');
  return change(id, (s, payments) => {
    if (payments.some((p) => p.id === key)) return null;
    const left = leftOn({ ...s, status: 'unpaid', payments });
    if (amount > left) throw fail(400, left > 0 ? `Only ${rupees(left)} is left on this statement.` : 'This statement is already paid.');
    return [...payments, { id: key, amount, method, date, note: String(body?.note ?? '').trim().slice(0, 200) || null }];
  });
}

export const removeFittingPayment = (id: string, paymentId: string) =>
  change(id, (_s, payments) => {
    if (!payments.some((p) => p.id === paymentId)) throw fail(404, 'That payment is already gone.');
    return payments.filter((p) => p.id !== paymentId);
  });

/** "Mark paid" and "Undo" from older screens. */
export const settleFittingStatement = (id: string, b: any) =>
  change(id, (s, payments) => {
    const left = leftOn({ ...s, status: 'unpaid', payments });
    if (left <= 0) return null;
    return [...payments, { id: `all-${Date.now()}`, amount: left, method: METHODS.includes(b?.paymentMethod) ? b.paymentMethod : 'cash', date: b?.paidAt ? new Date(b.paidAt) : new Date(), note: String(b?.paymentNote ?? '').trim() || null }];
  });
export const clearFittingPayments = (id: string) => change(id, () => []);
