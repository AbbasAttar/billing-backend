import { describe, expect, it } from 'vitest';
import { spraySizes } from '../src/services/sprayPerfume';
import { canPayOnline, priceOrder, readContact, readItems, type SoldProduct } from '../src/services/webOrder';

const gulab: SoldProduct = { id: '1', slug: 'aoh-gulab', name: 'AOH Gulab', price: 200, atarSizes: [{ label: '3ml', price: 120 }, { label: '12ml', price: 400 }] };
const perfume: SoldProduct = { id: '2', slug: 'noir', name: 'Noir', price: 950 };
const home = { name: 'Asha P', phone: '+91 98765 43210', address: '12 Station Road', city: 'Dahod', state: 'Gujarat', pincode: '389151' };

describe('website order', () => {
  it('uses the shop price for the size, never a price from the browser', () => {
    const wanted = readItems([{ slug: 'aoh-gulab', ml: 3, qty: 2, price: 1 }]);
    expect(priceOrder(wanted, [gulab], 'home')).toMatchObject({ items: [{ name: 'AOH Gulab 3 ml', qty: 2, price: 120 }], subtotal: 240, shipping: 80, total: 320 });
  });
  it('delivers free from ₹999 and never charges for pickup', () => {
    expect(priceOrder([{ slug: 'noir', qty: 1 }], [perfume], 'home')?.shipping).toBe(80);
    expect(priceOrder([{ slug: 'noir', qty: 2 }], [perfume], 'home')).toMatchObject({ shipping: 0, total: 1900 });
    expect(priceOrder([{ slug: 'noir', qty: 1 }], [perfume], 'pickup')).toMatchObject({ shipping: 0, total: 950 });
  });
  it('refuses a missing product, a size that is not sold and an empty order', () => {
    expect(priceOrder([{ slug: 'x', qty: 1 }], [null], 'home')).toBeNull();
    expect(priceOrder([{ slug: 'aoh-gulab', ml: 6, qty: 1 }], [gulab], 'home')).toBeNull();
    expect(priceOrder([{ slug: 'aoh-gulab', qty: 1 }], [gulab], 'home')).toBeNull();
    expect(priceOrder([], [], 'home')).toBeNull();
  });
  it('sells the attar as a spray perfume at attar + solvent + bottle + box, rounded up', () => {
    const sizes = spraySizes(gulab.atarSizes);
    // 30 ml: 7.5 ml attar at 400/12 (250) + 22.5 ml solvent at 1.5 (33.75) + bottle 33 + box 10 = 326.75
    expect(sizes).toEqual([{ label: '30ml', price: 330 }, { label: '50ml', price: 550 }, { label: '100ml', price: 1050 }]);
    expect(priceOrder([{ slug: 'aoh-gulab', ml: 30, qty: 1 }], [{ ...gulab, spraySizes: sizes }], 'pickup')).toMatchObject({ items: [{ name: 'AOH Gulab spray perfume 30 ml', price: 330 }], total: 330 });
    expect(spraySizes([{ label: '3ml', price: 120 }])).toBeUndefined();
  });
  it('joins repeated lines and keeps quantities sane', () => {
    expect(readItems([{ slug: 'a', ml: 3, qty: 1 }, { slug: 'a', ml: 3, qty: 2 }, { slug: 'b', qty: -5 }, { slug: '../x' }, { slug: 'c', qty: 999 }])).toEqual([
      { slug: 'a', ml: 3, qty: 3 }, { slug: 'b', ml: undefined, qty: 1 }, { slug: 'c', ml: undefined, qty: 10 },
    ]);
    expect(readItems('no')).toEqual([]);
  });
  it('checks the contact details', () => {
    expect(readContact(home)).toEqual({ contact: { ...home, phone: '9876543210', delivery: 'home' } });
    expect(readContact({ name: 'Asha', phone: '09876543210', delivery: 'pickup' })).toEqual({ contact: { name: 'Asha', phone: '9876543210', delivery: 'pickup' } });
    expect(readContact({ ...home, phone: '12345' })).toMatchObject({ field: 'phone' });
    expect(readContact({ ...home, pincode: '38915' })).toMatchObject({ field: 'pincode' });
    expect(readContact({ ...home, address: '' })).toMatchObject({ field: 'address' });
    expect(readContact(undefined)).toMatchObject({ field: 'name' });
  });
  it('offers online payment only with live keys', () => {
    expect(canPayOnline('rzp_test_abc', 'x'.repeat(20))).toBe(false);
    expect(canPayOnline('rzp_live_abc', 'x'.repeat(20))).toBe(true);
    expect(canPayOnline('rzp_live_abc', '')).toBe(false);
  });
});
