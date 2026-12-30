import { getAdminMessaging } from '../lib/firebaseAdmin';
import { FcmToken } from '../models/FcmToken.model';

const DEAD = ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token', 'messaging/invalid-argument'];
const TITLE = { new: 'New website order', started: 'Order started, not paid yet', paid: 'Website order paid' } as const;

/** Rings every device signed in to the admin. Never throws: what was saved matters more than its alert. */
async function ring(what: string, title: string, body: string, page: string): Promise<void> {
  try {
    const messaging = getAdminMessaging();
    if (!messaging) return;
    const tokens = (await FcmToken.find().lean()).map((d) => d.token);
    if (tokens.length === 0) return;
    const sent = await messaging.sendEachForMulticast({
      tokens,
      notification: { title, body },
      webpush: {
        headers: { Urgency: 'high' },
        fcmOptions: { link: `https://attarwala-admin.web.app${page}` },
        notification: { icon: '/favicon.ico', badge: '/favicon.ico', requireInteraction: true },
      },
    });
    // Phones that removed the app or the permission are forgotten.
    const dead = tokens.filter((_, i) => DEAD.includes(sent.responses[i].error?.code ?? ''));
    await Promise.all(dead.map((token) => FcmToken.deleteOne({ token })));
    console.log(`[alert] ${what}: reached ${sent.successCount} of ${tokens.length} devices`);
  } catch (err) {
    console.error(`[alert] ${what} failed:`, err);
  }
}

export function sendOrderAlert(
  kind: keyof typeof TITLE,
  order: { customerName: string; customerPhone?: string; total: number; items: { name: string; qty: number }[] },
): Promise<void> {
  const first = order.items[0];
  const more = order.items.length > 1 ? ` +${order.items.length - 1} more` : '';
  const body = `${order.customerName}${order.customerPhone ? `, ${order.customerPhone}` : ''}. ${first ? first.name : ''}${more}. ₹${order.total.toLocaleString('en-IN')}`;
  return ring(`order ${kind}`, TITLE[kind], body, '/v2/bills/orders');
}

export const sendEnquiryAlert = (e: { name: string; phone: string; about: string }): Promise<void> =>
  ring('enquiry', 'New website enquiry', `${e.name}, ${e.phone}. ${e.about}`, '/v2/customers/enquiries');
