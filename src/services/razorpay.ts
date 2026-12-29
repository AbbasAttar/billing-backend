import { env } from '../config/env';

/** Opens a payment for an amount in rupees. Returns Razorpay's order id, or null when it refused. */
export async function createRazorpayOrder(rupees: number, receipt: string): Promise<string | null> {
  try {
    const res = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64')}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ amount: Math.round(rupees * 100), currency: 'INR', receipt }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      console.error('[razorpay] order refused:', res.status, (await res.text()).slice(0, 300));
      return null;
    }
    return ((await res.json()) as { id: string }).id;
  } catch (err) {
    console.error('[razorpay] order failed:', (err as Error).message);
    return null;
  }
}
