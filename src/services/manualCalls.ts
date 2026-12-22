import { ManualCall } from '../models/ManualCall.model';
import { Customer } from '../models/Customer.model';

/** Calls the owner adds by hand. Kept apart from the automatic recall list so neither changes the other. */

export const MANUAL_REASONS = ['Ask about new glasses', 'Lens has come', 'Payment', 'Complaint', 'Something else'] as const;
export const MANUAL_OUTCOMES = ['visit_promised', 'not_needed', 'no_answer', 'wrong_number', 'do_not_contact', 'whatsapp_sent'] as const;
export type ManualOutcome = (typeof MANUAL_OUTCOMES)[number];

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;
const DONE_DAYS = 30;

/** YYYY-MM-DD in India time. */
export const istDay = (ms: number = Date.now()) => new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
export const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

export interface ManualCallView {
  _id: string;
  customerId: string | null;
  name: string;
  phone: string;
  reason: string;
  note: string;
  dueDay: string;
  status: 'open' | 'done';
  outcome: string | null;
  answerNote: string;
  noAnswerCount: number;
  doneAt: string | null;
}

const view = (d: any): ManualCallView => ({
  _id: String(d._id),
  customerId: d.customer ? String(d.customer) : null,
  name: d.name,
  phone: d.phone ?? '',
  reason: d.reason,
  note: d.note ?? '',
  dueDay: d.dueDay,
  status: d.status === 'done' ? 'done' : 'open',
  outcome: d.outcome ?? null,
  answerNote: d.answerNote ?? '',
  noAnswerCount: Number(d.noAnswerCount) || 0,
  doneAt: d.doneAt ? new Date(d.doneAt?.toDate?.() ?? d.doneAt).toISOString() : null,
});

/** Splits saved calls into due now (today or overdue), later days, and done in the last 30 days. */
export function sortManualCalls(docs: any[], now: number = Date.now()) {
  const today = istDay(now);
  const since = now - DONE_DAYS * DAY_MS;
  const all = docs.map(view);
  return {
    today,
    open: all.filter((c) => c.status === 'open' && c.dueDay <= today).sort((a, b) => a.dueDay.localeCompare(b.dueDay)),
    upcoming: all.filter((c) => c.status === 'open' && c.dueDay > today).sort((a, b) => a.dueDay.localeCompare(b.dueDay)),
    done: all
      .filter((c) => c.status === 'done' && c.doneAt && Date.parse(c.doneAt) >= since)
      .sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? '')),
  };
}

/** What an answer does: "no answer" tries again tomorrow, anything else closes the call. */
export function afterOutcome(doc: { noAnswerCount?: number }, outcome: ManualOutcome, now: number = Date.now()) {
  if (outcome === 'no_answer') {
    return { status: 'open' as const, outcome, noAnswerCount: (Number(doc.noAnswerCount) || 0) + 1, dueDay: istDay(now + DAY_MS), doneAt: null };
  }
  return { status: 'done' as const, outcome, doneAt: new Date(now) };
}

export interface NewManualCall {
  customerId?: string;
  name?: string;
  phone?: string;
  reason?: string;
  note?: string;
  dueDay?: string;
}

/** Checks a new call; returns the problem in plain words, or null. */
export function manualCallProblem(b: NewManualCall, today: string = istDay()): string | null {
  if (!b.customerId && !String(b.name ?? '').trim()) return 'Pick a customer or type a name';
  if (!MANUAL_REASONS.includes(b.reason as (typeof MANUAL_REASONS)[number])) return 'Pick why to call';
  if (!isDay(b.dueDay)) return 'Pick a day';
  if (b.dueDay < today) return 'Pick today or a later day';
  return null;
}

export async function listManualCalls() {
  const docs = await ManualCall.find({}).lean();
  return sortManualCalls(docs as any[]);
}

export async function addManualCall(b: NewManualCall, staff?: string) {
  const problem = manualCallProblem(b);
  if (problem) throw Object.assign(new Error(problem), { status: 400 });
  let name = String(b.name ?? '').trim();
  let phone = String(b.phone ?? '').trim();
  if (b.customerId) {
    const c: any = await Customer.findById(b.customerId);
    if (!c) throw Object.assign(new Error('Customer not found'), { status: 404 });
    name = name || c.name;
    phone = phone || c.mobileNumber || '';
  }
  const doc = await ManualCall.create({
    customer: b.customerId ?? null,
    name: name.slice(0, 120),
    phone: phone.slice(0, 20),
    reason: b.reason,
    note: String(b.note ?? '').trim().slice(0, 500),
    dueDay: b.dueDay,
    status: 'open',
    outcome: null,
    noAnswerCount: 0,
    doneAt: null,
    ...(staff ? { createdBy: staff } : {}),
  });
  return view(doc);
}

export async function logManualOutcome(id: string, outcome: ManualOutcome, note?: unknown) {
  if (!MANUAL_OUTCOMES.includes(outcome)) throw Object.assign(new Error('Unknown outcome'), { status: 400 });
  const doc: any = await ManualCall.findById(id);
  if (!doc) throw Object.assign(new Error('Call not found'), { status: 404 });
  const change = { ...afterOutcome(doc, outcome), answerNote: typeof note === 'string' ? note.trim().slice(0, 500) || null : null };
  const saved = await ManualCall.findByIdAndUpdate(id, change, { new: true });
  if (doc.customer && (outcome === 'wrong_number' || outcome === 'do_not_contact')) {
    await Customer.findByIdAndUpdate(String(doc.customer), outcome === 'wrong_number' ? { phoneInvalid: true } : { contactPreference: 'no_contact' });
  }
  return view(saved ?? { ...doc, ...change });
}

export async function removeManualCall(id: string) {
  const doc = await ManualCall.findByIdAndDelete(id);
  if (!doc) throw Object.assign(new Error('Call not found'), { status: 404 });
  return { success: true };
}
