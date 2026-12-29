import { getAdminMessaging } from '../lib/firebaseAdmin';
import { FcmToken } from '../models/FcmToken.model';

const DEAD = ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token', 'messaging/invalid-argument'];
const TITLE = { new: 'New website order', started: 'Order started, not paid yet', paid: 'Website order paid' } as const;

/** Tells every device signed in to the admin about an order. Never throws: an order matters more than its alert. */
export async function sendOrderAlert(
  kind: keyof typeof TITLE,
  order: { customerName: string; customerPhone?: string; total: number; items: { name: string; qty: number }[] },
): Promise<void> {
  try {
    const messaging = getAdminMessaging();
    if (!messaging) return;
    const tokens = (await FcmToken.find().lean()).map((d) => d.token);
    if (tokens.length === 0) return;

    const first = order.items[0];
    const more = order.items.length > 1 ? ` +${order.items.length - 1} more` : '';
    const body = `${order.customerName}${order.customerPhone ? `, ${order.customerPhone}` : ''}. ${first ? first.name : ''}${more}. ₹${order.total.toLocaleString('en-IN')}`;
    const sent = await messaging.sendEachForMulticast({
      tokens,
      notification: { title: TITLE[kind], body },
      webpush: {
        headers: { Urgency: 'high' },
        fcmOptions: { link: 'https://attarwala-admin.web.app/v2/bills/orders' },
        notification: { icon: '/favicon.ico', badge: '/favicon.ico', requireInteraction: true },
      },
    });
    // Phones that removed the app or the permission are forgotten.
    const dead = tokens.filter((_, i) => DEAD.includes(sent.responses[i].error?.code ?? ''));
    await Promise.all(dead.map((token) => FcmToken.deleteOne({ token })));
    console.log(`[order alert] ${kind}: reached ${sent.successCount} of ${tokens.length} devices`);
  } catch (err) {
    console.error('[order alert] failed:', err);
  }
}
