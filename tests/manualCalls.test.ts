import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/lib/firestoreDb', () => ({ getDb: () => ({}) }));

const { afterOutcome, istDay, manualCallProblem, sortManualCalls } = await import('../src/services/manualCalls');

// 22 Dec 2026, 11:00 in India.
const now = Date.parse('2026-12-22T05:30:00Z');

describe('calls added by hand', () => {
  it('uses the India date, even late at night UTC', () => {
    expect(istDay(Date.parse('2026-12-22T20:00:00Z'))).toBe('2026-12-23');
    expect(istDay(now)).toBe('2026-12-22');
  });

  it('needs a person, a reason and today or a later day', () => {
    const ok = { name: 'Asha', reason: 'Lens has come', dueDay: '2026-12-22' };
    expect(manualCallProblem(ok, '2026-12-22')).toBeNull();
    expect(manualCallProblem({ customerId: 'c1', reason: 'Payment', dueDay: '2026-12-24' }, '2026-12-22')).toBeNull();
    expect(manualCallProblem({ ...ok, name: ' ' }, '2026-12-22')).toBe('Pick a customer or type a name');
    expect(manualCallProblem({ ...ok, reason: 'Gossip' }, '2026-12-22')).toBe('Pick why to call');
    expect(manualCallProblem({ ...ok, dueDay: '24/12' }, '2026-12-22')).toBe('Pick a day');
    expect(manualCallProblem({ ...ok, dueDay: '2026-12-21' }, '2026-12-22')).toBe('Pick today or a later day');
  });

  it('sorts into due now, later days and done in the last 30 days', () => {
    const r = sortManualCalls(
      [
        { _id: 'a', name: 'A', reason: 'Payment', dueDay: '2026-12-22', status: 'open' },
        { _id: 'b', name: 'B', reason: 'Payment', dueDay: '2026-12-20', status: 'open' },
        { _id: 'c', name: 'C', reason: 'Payment', dueDay: '2026-12-24', status: 'open' },
        { _id: 'd', name: 'D', reason: 'Payment', dueDay: '2026-12-01', status: 'done', doneAt: new Date('2026-12-21T10:00:00Z') },
        { _id: 'e', name: 'E', reason: 'Payment', dueDay: '2026-10-01', status: 'done', doneAt: new Date('2026-10-02T10:00:00Z') },
      ],
      now,
    );
    expect(r.today).toBe('2026-12-22');
    expect(r.open.map((c) => c._id)).toEqual(['b', 'a']);
    expect(r.upcoming.map((c) => c._id)).toEqual(['c']);
    expect(r.done.map((c) => c._id)).toEqual(['d']);
    expect(r.open[0]).toMatchObject({ customerId: null, phone: '', note: '', noAnswerCount: 0 });
  });

  it('no answer tries again tomorrow; any other answer closes it', () => {
    expect(afterOutcome({ noAnswerCount: 1 }, 'no_answer', now)).toEqual({ status: 'open', outcome: 'no_answer', noAnswerCount: 2, dueDay: '2026-12-23', doneAt: null });
    expect(afterOutcome({}, 'visit_promised', now)).toEqual({ status: 'done', outcome: 'visit_promised', doneAt: new Date(now) });
  });
});
