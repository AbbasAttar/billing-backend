import { createFirestoreModel, BaseDoc } from '../lib/firestoreModel';

/** One item whose stock was set to what was counted. */
export interface StockFixLine {
  id: string;
  name: string;
  was: number;
  now: number;
}

/** A record of stock put right from a shelf count, so any change can be looked up later. */
export interface IStockFix extends BaseDoc {
  kind: string;
  at: Date;
  by?: string | null;
  lines: StockFixLine[];
}

export const StockFix = createFirestoreModel<IStockFix>('stockfixes');
