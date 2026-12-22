/**
 * One-time tidy of the lab board, asked for by the owner on 22 Dec 2026:
 *   To order  -> Ordered    (every open lens has already gone to the supplier)
 *   Fitting   -> Completed
 *   Ready     -> Completed  (fitted in the last 8 days; older ones are already off the board)
 * Only the lab step changes. Bills, prices, stock and purchases are not touched.
 *
 *   npx ts-node --transpile-only src/scripts/completeLabJobs.ts           (count only)
 *   npx ts-node --transpile-only src/scripts/completeLabJobs.ts --apply
 *   npx ts-node --transpile-only src/scripts/completeLabJobs.ts --undo backups/<file>.json
 */
import '../config/env';
import fs from 'fs';
import { InvoiceItem } from '../models/InvoiceItem.model';

const APPLY = process.argv.includes('--apply');
const undoFile = process.argv[process.argv.indexOf('--undo') + 1];
const FIELDS = ['labStatus', 'sentToWholesaler', 'wholesalerOrderDate', 'labCompletedDate'] as const;
const idOf = (i: any) => String(i._id || i.id);
const set = (id: string, $set: Record<string, any>) => InvoiceItem.updateMany({ _id: { $in: [id] } }, { $set });

async function run() {
  if (process.argv.includes('--undo')) {
    const rows = JSON.parse(fs.readFileSync(undoFile, 'utf8')) as any[];
    for (const { id, wholesalerOrderDate, ...was } of rows) {
      await set(id, { ...was, wholesalerOrderDate: wholesalerOrderDate ? new Date(wholesalerOrderDate) : null });
    }
    console.log(`Put back ${rows.length}`);
    return;
  }

  const since = Date.now() - 8 * 86_400_000;
  const [open, received, fitted] = await Promise.all([
    InvoiceItem.find({ isLabItem: true, isOpenLabJob: true }).lean(),
    InvoiceItem.find({ isLabItem: true, labStatus: 'received' }).lean(),
    InvoiceItem.find({ isLabItem: true, labStatus: 'fitted' }).lean(),
  ]);
  const toOrder = open.filter((i: any) => i.labStatus !== 'sent' && !i.sentToWholesaler);
  const ready = fitted.filter((i: any) => new Date(i.labFittedDate || i.createdAt).getTime() >= since);
  console.log(`To order: ${toOrder.length}, already Ordered: ${open.length - toOrder.length}, Fitting: ${received.length}, Ready: ${ready.length}`);
  console.log('To order, oldest and newest:', toOrder.map((i: any) => new Date(i.createdAt).toISOString().slice(0, 10)).sort().filter((_, n, a) => n === 0 || n === a.length - 1).join(' .. '));
  if (!APPLY) return;

  const done = [...received, ...ready];
  fs.mkdirSync('backups', { recursive: true });
  const undo = `backups/completeLabJobs-undo-${Date.now()}.json`;
  fs.writeFileSync(undo, JSON.stringify([...toOrder, ...done].map((i: any) => ({ id: idOf(i), ...Object.fromEntries(FIELDS.map((f) => [f, i[f] ?? null])) })), null, 1));
  // The real send day is not known; the bill day keeps "late" honest.
  for (const i of toOrder as any[]) await set(idOf(i), { labStatus: 'sent', sentToWholesaler: true, wholesalerOrderDate: new Date(i.createdAt) });
  const now = new Date();
  for (const i of done as any[]) await set(idOf(i), { labStatus: 'completed', labCompletedDate: now });
  console.log(`Ordered ${toOrder.length}, completed ${done.length}. To undo: ${undo}`);
}

run().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
