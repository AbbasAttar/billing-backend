import { createFirestoreModel, BaseDoc } from '../lib/firestoreModel';

/** The cash count at the end of one shop day. The document id is the day. */
export interface IDayClose extends BaseDoc {
  /** YYYY-MM-DD in India time */
  day: string;
  counted: number;
  /** what the bills and payouts said should be in the drawer */
  expected: number;
  /** cash left for the next morning */
  leave: number;
  reason?: string | null;
  closedAt: Date;
  closedBy?: string | null;
}

export const DayClose = createFirestoreModel<IDayClose>('daycloses');
