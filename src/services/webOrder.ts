import { randomInt } from 'crypto';
import type { IOrderItem } from '../models/Order.model';

/** Keep in step with DELIVERY_CHARGE and FREE_DELIVERY_FROM in aoh-website/src/lib/constants.ts. */
export const DELIVERY_CHARGE = 80;
export const FREE_DELIVERY_FROM = 999;
const MAX_LINES = 20;
const MAX_QTY = 10;

export interface WantedItem { slug: string; ml?: number; qty: number }
export interface SoldProduct { id: string; slug: string; name: string; price: number; atarSizes?: { label: string; price: number }[]; spraySizes?: { label: string; price: number }[]; primaryImage?: string }
export interface OrderContact { name: string; phone: string; delivery: 'home' | 'pickup'; address?: string; city?: string; state?: string; pincode?: string }

export const words = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** The 10 digits of an Indian mobile number, or nothing. */
export function cleanPhone(raw: unknown): string | undefined {
  const phone = String(raw ?? '').replace(/\D/g, '').replace(/^(0|91)(?=\d{10}$)/, '');
  return /^[6-9]\d{9}$/.test(phone) ? phone : undefined;
}

export function readItems(raw: unknown): WantedItem[] {
  if (!Array.isArray(raw)) return [];
  const merged = new Map<string, WantedItem>();
  for (const r of raw.slice(0, MAX_LINES)) {
    const slug = words(r?.slug, 120);
    if (!/^[a-z0-9-]+$/i.test(slug)) continue;
    const ml = Number.isInteger(r.ml) && r.ml > 0 ? (r.ml as number) : undefined;
    const qty = Math.min(MAX_QTY, Math.max(1, Math.floor(Number(r.qty)) || 1));
    const key = `${slug}.${ml ?? ''}`;
    merged.set(key, { slug, ml, qty: Math.min(MAX_QTY, (merged.get(key)?.qty ?? 0) + qty) });
  }
  return [...merged.values()];
}

/** The contact part of an order, or what is wrong with it in words for the customer. */
export function readContact(raw: any): { contact: OrderContact } | { problem: string; field: string } {
  const name = words(raw?.name, 80);
  const phone = cleanPhone(raw?.phone);
  if (name.length < 2) return { field: 'name', problem: 'Please type your name.' };
  if (!phone) return { field: 'phone', problem: 'Please type a 10-digit mobile number.' };
  if (raw?.delivery === 'pickup') return { contact: { name, phone, delivery: 'pickup' } };
  const address = words(raw?.address, 300), city = words(raw?.city, 80), state = words(raw?.state, 60);
  const pincode = String(raw?.pincode ?? '').replace(/\D/g, '');
  if (address.length < 5) return { field: 'address', problem: 'Please type your house number, street and area.' };
  if (!/^[1-9]\d{5}$/.test(pincode)) return { field: 'pincode', problem: 'Please type the 6-digit pincode.' };
  if (!city) return { field: 'city', problem: 'Please type your town or city.' };
  if (!state) return { field: 'state', problem: 'Please choose your state.' };
  return { contact: { name, phone, delivery: 'home', address, city, state, pincode } };
}

/** Prices come from the catalogue only; whatever the browser says about money is ignored. */
export function priceOrder(wanted: WantedItem[], products: (SoldProduct | null)[], delivery: 'home' | 'pickup') {
  const items: IOrderItem[] = [];
  for (const [i, w] of wanted.entries()) {
    const p = products[i];
    if (!p) return null;
    const sizes = p.atarSizes ?? [];
    const isSize = (s: { label: string }) => parseInt(s.label, 10) === w.ml;
    const spray = p.spraySizes?.find(isSize);
    const size = sizes.find(isSize) ?? spray;
    const price = sizes.length ? size?.price : p.price;
    if (!price || price <= 0) return null;
    items.push({ name: size ? `${p.name}${size === spray ? ' spray perfume' : ''} ${w.ml} ml` : p.name, qty: w.qty, price, productId: p.id, slug: p.slug, category: 'fragrances', ...(p.primaryImage ? { image: p.primaryImage } : {}) });
  }
  if (!items.length) return null;
  const subtotal = items.reduce((sum, i) => sum + i.price * i.qty, 0);
  const shipping = delivery === 'pickup' || subtotal >= FREE_DELIVERY_FROM ? 0 : DELIVERY_CHARGE;
  return { items, subtotal, shipping, total: subtotal + shipping };
}

/** Short enough to say on the phone. */
export const newOrderNo = () => `A${randomInt(100000, 1000000)}`;

/** Test keys take no real money, so customers are only offered online payment with live ones. */
export const canPayOnline = (keyId: string, secret: string) => keyId.startsWith('rzp_live_') && secret.length > 10;
