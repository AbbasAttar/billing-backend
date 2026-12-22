import { describe, expect, it } from 'vitest';
import { changePickup, isPickupOpen } from '../src/services/pickup';
import { contactLensName, moveBoxes } from '../src/services/contactLensStock';
import { requiredRole } from '../src/middleware/accessPolicy';

const now = new Date('2026-12-22T10:00:00Z');
const ok = (r: ReturnType<typeof changePickup>) => { if ('error' in r) throw new Error(r.error); return r.pickup; };

describe('pickup', () => {
  it('goes waiting, ready, done and keeps when each happened', () => {
    const a = ok(changePickup(null, { state: 'waiting', promisedDay: '2026-12-25' }, now));
    expect(a).toMatchObject({ state: 'waiting', promisedDay: '2026-12-25', readyAt: null, doneAt: null });
    expect(isPickupOpen(a)).toBe(true);
    const b = ok(changePickup(a, { state: 'ready' }, now));
    expect(b.readyAt).toEqual(now);
    expect(b.promisedDay).toBe('2026-12-25');
    const told = ok(changePickup(b, { told: true }, now));
    expect(told).toMatchObject({ state: 'ready', toldAt: now });
    const c = ok(changePickup(told, { state: 'done' }, new Date('2026-12-26T10:00:00Z')));
    expect(c.readyAt).toEqual(now);
    expect(isPickupOpen(c)).toBe(false);
  });
  it('can be put back', () => {
    const done = ok(changePickup(null, { state: 'done' }, now));
    expect(ok(changePickup(done, { state: 'waiting' }, now))).toMatchObject({ doneAt: null, readyAt: null });
  });
  it('refuses nonsense', () => {
    expect(changePickup(null, { state: 'gone' })).toHaveProperty('error');
    expect(changePickup(null, { state: 'waiting', promisedDay: '2026-02-31' })).toHaveProperty('error');
    expect(changePickup(null, {})).toHaveProperty('error');
    expect(isPickupOpen(null)).toBe(false);
  });
  it('is counter work, so staff may use it', () => {
    expect(requiredRole('GET', '/invoices/pickups')).toBe('staff');
    expect(requiredRole('PATCH', '/invoices/abc/pickup')).toBe('staff');
  });
});

describe('contact lens boxes', () => {
  it('sells and puts back, never below zero', () => {
    const pending = new Map<string, number>();
    moveBoxes('a', { stock: 3 }, -2, pending);
    moveBoxes('a', { stock: 3 }, -2, pending);
    expect(pending.get('a')).toBe(0);
    moveBoxes('b', { stock: 1 }, 2, pending);
    expect(pending.get('b')).toBe(3);
    moveBoxes('c', null, 1, pending);
    expect(pending.has('c')).toBe(false);
    expect(contactLensName({ brand: 'Acme', name: 'Daily' })).toBe('Acme Daily');
  });
});
