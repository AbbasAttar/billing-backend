import crypto from 'crypto';
import { env } from '../config/env';

/**
 * Compact HMAC-signed customer session token: base64url(payload).base64url(signature).
 * Issued by /auth/login and /auth/register so storefront calls can prove which customer
 * they act for, instead of trusting a phone number sent in the query or body.
 */

const CUSTOMER_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days, matches the NextAuth session

interface CustomerTokenPayload {
  sub: string; // customer: normalized phone (digits only); google: verified email, lower case
  typ: 'customer' | 'google';
  exp: number; // unix seconds
}

const b64url = (buf: Buffer | string) => Buffer.from(buf).toString('base64url');

function sign(data: string): string {
  return crypto.createHmac('sha256', env.CUSTOMER_TOKEN_SECRET).update(data).digest('base64url');
}

/** Constant-time string comparison; false when lengths differ. */
export function safeEqual(a: string | undefined | null, b: string | undefined | null): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

/** Returns undefined when CUSTOMER_TOKEN_SECRET is not configured. */
export const issueCustomerToken = (phone: string) => issue('customer', phone.replace(/\D/g, ''));

/** For someone signed in with Google; the caller must know that Google confirmed the email. */
export const issueGoogleToken = (email: string) => issue('google', email.trim().toLowerCase());

function issue(typ: CustomerTokenPayload['typ'], sub: string): string | undefined {
  if (!env.CUSTOMER_TOKEN_SECRET) return undefined;
  const payload: CustomerTokenPayload = {
    sub,
    typ,
    exp: Math.floor(Date.now() / 1000) + CUSTOMER_TOKEN_TTL_SECONDS,
  };
  const body = b64url(JSON.stringify(payload));
  return `${body}.${sign(body)}`;
}

/** Returns the customer's phone if the token is valid and unexpired, otherwise null. */
export const verifyCustomerToken = (token: string) => verify('customer', token);

/** Returns the Google customer's email if the token is valid and unexpired, otherwise null. */
export const verifyGoogleToken = (token: string) => verify('google', token);

function verify(typ: CustomerTokenPayload['typ'], token: string): string | null {
  if (!env.CUSTOMER_TOKEN_SECRET || !token) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig || !safeEqual(sig, sign(body))) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as CustomerTokenPayload;
    if (payload.typ !== typ || !payload.sub) return null;
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload.sub;
  } catch {
    return null;
  }
}
