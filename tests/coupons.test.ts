import { describe, it, expect } from 'vitest';
import { amountFor, callOfferMessage, couponProblem, couponTexts, fitProblem, normalizeCode, randomCode, refillMessage, refillOffer } from '../src/services/coupons';

const attar = { _id: 'g1', type: 'attar', name: 'Gulab', variants: [{ label: 'Grade 1', sellPrice: 600 }, { label: 'Grade 2', sellPrice: 250 }] };
const perfume = { _id: 'p1', type: 'perfume', name: 'Aura 80ml', variants: [{ label: '80ml', sellPrice: 1200 }] };
const costly = { _id: 'p2', type: 'perfume', name: 'Oud Royale', sellPrice: 5000, variants: [] };

describe('offer from the last bill', () => {
  it('10% of the same size, rounded down to ₹10, between ₹30 and ₹150', () => {
    expect(amountFor(600)).toBe(60);
    expect(amountFor(1290)).toBe(120);
    expect(amountFor(5000)).toBe(150);
    expect(amountFor(250)).toBe(0); // ₹20 would be too small: tester instead
  });

  it('attar by the tola is offered as 12 ml of the same grade', () => {
    const o = refillOffer(attar, 'Grade 1');
    expect(o).toMatchObject({ kind: 'amount', amount: 60, basePrice: 600, sizeLabel: '12 ml', target: { fragranceId: 'g1', grade: 'Grade 1', minTola: 1 } });
    expect(o.label).toBe('₹60 off Gulab Grade 1 12 ml attar');
  });

  it('a cheap attar gets a tester, not ₹20 off', () => {
    const o = refillOffer(attar, 'Grade 2');
    expect(o.kind).toBe('tester');
    expect(o.amount).toBe(0);
  });

  it('perfume: same bottle, named as perfume, size not repeated', () => {
    const o = refillOffer(perfume, '80ml');
    expect(o).toMatchObject({ kind: 'amount', amount: 120, productName: 'Aura 80ml', productType: 'perfume', target: { minTola: null } });
    const msg = refillMessage('santosh pasaya', o, 'AOH-K7M2', new Date('2026-12-22T12:00:00Z'));
    expect(msg).toContain('Namaste Santosh ji 🙏 Aapka *Aura 80ml perfume*');
    expect(msg).toContain('₹1,200 ki jagah ₹1,080');
    expect(msg).toContain('22 Dec');
    expect(msg).not.toContain('attar');
    expect(msg.split('\n').length).toBeLessThanOrEqual(4);
  });

  it('caps a costly bottle at ₹150', () => {
    expect(refillOffer(costly, null).amount).toBe(150);
  });
});

describe('codes', () => {
  it('look like AOH-XXXX without 0/O/1/I', () => {
    const c = randomCode();
    expect(c).toMatch(/^AOH-[A-HJ-NP-Z2-9]{4}$/);
  });
  it('are read however staff type them', () => {
    expect(normalizeCode(' aoh k7m2 ')).toBe('AOH-K7M2');
    expect(normalizeCode('k7m2')).toBe('AOH-K7M2');
    expect(normalizeCode('AOH-K7M2')).toBe('AOH-K7M2');
  });
});

describe('using a code on a bill', () => {
  const now = new Date('2026-12-16T10:00:00Z');
  const base = {
    status: 'issued' as const,
    expiresAt: new Date('2026-12-22T18:29:59Z'),
    customer: 'c1',
    kind: 'amount' as const,
    amount: 60,
    target: { fragranceId: 'g1', grade: 'Grade 1', minTola: 1 },
  };
  const gulab12 = { type: 'fragrance', fragrance: 'g1', fragranceGrade: 'Grade 1', quantity: 1, price: 600 };

  it('works for the right customer, product and size', () => {
    expect(couponProblem(base, 'c1', [gulab12], now)).toBeNull();
  });
  it('is locked to the customer', () => {
    expect(couponProblem(base, 'c2', [gulab12], now)).toMatch(/another customer/);
    expect(couponProblem(base, null, [gulab12], now)).toMatch(/another customer/);
  });
  it('can be used once', () => {
    expect(couponProblem({ ...base, status: 'redeemed', redeemedInvoiceNumber: 'INV1090/26-27' } as any, 'c1', [gulab12], now)).toMatch(
      /already used on INV1090/,
    );
  });
  it('expires', () => {
    expect(couponProblem(base, 'c1', [gulab12], new Date('2026-12-23T00:00:00Z'))).toMatch(/expired/);
  });
  it('needs the 12 ml bottle, not 6 ml, and the same grade', () => {
    expect(couponProblem(base, 'c1', [{ ...gulab12, quantity: 0.5 }], now)).toMatch(/product and size/);
    expect(couponProblem(base, 'c1', [{ ...gulab12, fragranceGrade: 'Grade 2' }], now)).toMatch(/product and size/);
    expect(couponProblem(base, 'c1', [{ ...gulab12, quantity: 2 }], now)).toBeNull();
  });
  it('tester codes need any full size', () => {
    const tester = { ...base, kind: 'tester' as const, amount: 0, target: { fragranceId: null, grade: null, minTola: null } };
    expect(fitProblem(tester, [{ type: 'fragrance', fragrance: 'x', quantity: 0.25, price: 400 }])).toMatch(/12 ml attar or a full perfume/);
    expect(fitProblem(tester, [{ type: 'fragrance', fragrance: 'x', quantity: 1, price: 400 }])).toBeNull();
    expect(fitProblem(tester, [{ type: 'frame', quantity: 1, price: 900 }])).toMatch(/12 ml attar/);
  });
});

describe('offers given on a call', () => {
  const c = { status: 'issued', expiresAt: new Date(Date.now() + 864e5), customer: 'c1', kind: 'amount', amount: 200, target: { any: true, minBill: 1500 } } as any;
  const line = (type: string, price: number) => ({ type, quantity: 1, price });
  it('work on any item once the bill is big enough, for that customer only', () => {
    expect(couponProblem(c, 'c1', [line('frame', 1000), line('opticalLens', 600)])).toBeNull();
    expect(couponProblem(c, 'c1', [line('frame', 1000)])).toMatch('₹1,500 or more');
    expect(couponProblem(c, 'c2', [line('frame', 2000)])).toMatch('another customer');
    expect(fitProblem({ ...c, target: { any: true } }, [line('fragrance', 150)])).toMatch('smaller than the offer');
  });
  it('the message has the code, the amount and the day', () => {
    const m = callOfferMessage('test rana', { amount: 200, minBill: 1500 }, 'AOH-K7M2', new Date('2027-01-06T18:29:59Z'));
    for (const x of ['Test ji', '₹200 off', 'AOH-K7M2', '₹1,500', '6 Jan']) expect(m).toContain(x);
  });
});

describe('offers in every language', () => {
  const base = { customerName: 'test rana', code: 'AOH-K7M2', expiresAt: new Date('2027-01-06T18:29:59Z'), message: 'hindi', target: {} };
  it.each([
    ['call offer', { ...base, kind: 'amount' as const, amount: 200, target: { any: true, minBill: 1500 } }, ['₹200', '₹1,500']],
    ['refill', { ...base, kind: 'amount' as const, amount: 60, productName: 'Majmua', sizeLabel: '12 ml', productType: 'attar', basePrice: 600 }, ['Majmua 12 ml attar', '₹600', '₹540']],
    ['refill tester', { ...base, kind: 'tester' as const, amount: 0, productName: 'Majmua', productType: 'attar', basePrice: 100 }, ['Majmua attar', '3 ml']],
    ['new arrival', { ...base, kind: 'tester' as const, amount: 0, productType: 'attar', testerName: 'Oudh' }, ['*Oudh*', '3 ml', '12 ml']],
  ])('%s keeps the same facts', (_n, c, facts) => {
    const t = couponTexts(c);
    expect(t.hi).toBe('hindi');
    expect(t.en).toMatch(/^Hello Test ji/);
    expect(t.gu).toMatch(/^નમસ્તે Test જી/);
    for (const x of [t.en, t.gu]) for (const f of [...facts, 'AOH-K7M2', '6 Jan']) expect(x).toContain(f);
  });
});
