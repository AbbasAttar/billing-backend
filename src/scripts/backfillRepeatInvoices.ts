/**
 * One-time backfill: applies the "repeat vs new lead" rule to old bills.
 *
 * Per customer, bills are ordered by billDate (then createdAt):
 *   - first bill  -> new lead:  isNewCustomer=true,  visitNumber=1, source kept
 *                    (a first bill tagged "repeat" has that tag removed -> source "not recorded")
 *   - later bills -> repeat:    isNewCustomer=false, visitNumber=n, acquisitionSource='repeat'
 *
 * Bills with no customer are skipped. Stamps `updatedAt` so collection mirrors pick the change up.
 * Idempotent. Defaults to a DRY RUN.
 *
 *   npx ts-node --transpile-only src/scripts/backfillRepeatInvoices.ts                 # dry run
 *   npx ts-node --transpile-only src/scripts/backfillRepeatInvoices.ts --apply         # write
 *   add --keep-first-repeat to leave "repeat" on first bills (pre-system customers)
 */
import { FieldValue } from 'firebase-admin/firestore';
import { getDb } from '../lib/firestoreDb';

const apply = process.argv.includes('--apply');
const keepFirstRepeat = process.argv.includes('--keep-first-repeat');

const toMs = (v: any): number => {
  if (!v) return 0;
  if (typeof v.toDate === 'function') return v.toDate().getTime();
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? t : 0;
};

async function run() {
  console.log(`[repeat-backfill] mode=${apply ? 'APPLY' : 'DRY RUN'}${keepFirstRepeat ? ' keep-first-repeat' : ''}`);
  const db = getDb();
  const snap = await db.collection('invoices').get();

  const byCustomer = new Map<string, FirebaseFirestore.QueryDocumentSnapshot[]>();
  let noCustomer = 0;
  for (const doc of snap.docs) {
    const c = doc.data().customer;
    const key = c && typeof c === 'object' ? String(c.id ?? c._id ?? '') : String(c ?? '');
    if (!key) { noCustomer++; continue; }
    if (!byCustomer.has(key)) byCustomer.set(key, []);
    byCustomer.get(key)!.push(doc);
  }

  const stats = { toRepeat: 0, firstRepeatCleared: 0, flagsOnly: 0, unchanged: 0 };
  const updates: { ref: FirebaseFirestore.DocumentReference; data: Record<string, any> }[] = [];

  for (const docs of byCustomer.values()) {
    docs.sort((a, b) => toMs(a.data().billDate) - toMs(b.data().billDate) || toMs(a.data().createdAt) - toMs(b.data().createdAt));
    docs.forEach((doc, i) => {
      const d = doc.data();
      const first = i === 0;
      const data: Record<string, any> = {};
      if (d.isNewCustomer !== first) data.isNewCustomer = first;
      if (d.visitNumber !== i + 1) data.visitNumber = i + 1;
      let kind: keyof typeof stats = 'flagsOnly';
      if (!first && d.acquisitionSource !== 'repeat') {
        data.acquisitionSource = 'repeat';
        kind = 'toRepeat';
      } else if (first && d.acquisitionSource === 'repeat' && !keepFirstRepeat) {
        data.acquisitionSource = FieldValue.delete();
        kind = 'firstRepeatCleared';
      }
      if (!Object.keys(data).length) { stats.unchanged++; return; }
      stats[kind]++;
      updates.push({ ref: doc.ref, data });
    });
  }

  if (apply) {
    for (let i = 0; i < updates.length; i += 400) {
      const batch = db.batch();
      const now = new Date();
      for (const u of updates.slice(i, i + 400)) batch.update(u.ref, { ...u.data, updatedAt: now });
      await batch.commit();
    }
  }

  console.log(
    `[repeat-backfill] bills=${snap.size} customers=${byCustomer.size} noCustomer=${noCustomer}\n` +
      `  ${apply ? 'set' : 'would set'} to repeat (later bills):        ${stats.toRepeat}\n` +
      `  ${apply ? 'cleared' : 'would clear'} "repeat" on first bills:      ${stats.firstRepeatCleared}\n` +
      `  ${apply ? 'fixed' : 'would fix'} only new/visit flags:            ${stats.flagsOnly}\n` +
      `  already correct:                          ${stats.unchanged}`,
  );
  if (!apply) console.log('[repeat-backfill] dry run only. Re-run with --apply to write.');
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[repeat-backfill] failed:', err);
    process.exit(1);
  });
