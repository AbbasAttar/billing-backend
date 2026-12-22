import { createFirestoreModel, BaseDoc } from '../lib/firestoreModel';

/** The shelf count in progress for one kind of stock. The document id is the kind. */
export interface IStockCount extends BaseDoc {
  kind: string;
  /** A list, not a map: Firestore merge-writes keep map keys, so a cleared count would come back. */
  entries: { id: string; n: number }[];
  startedAt?: Date | null;
}

export const StockCount = createFirestoreModel<IStockCount>('stockcounts');
