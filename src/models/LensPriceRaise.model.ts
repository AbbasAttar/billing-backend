import { createFirestoreModel, BaseDoc } from '../lib/firestoreModel';

/** A raise (or cut) of the lens price list, now or from a later day. */
export interface ILensPriceRaise extends BaseDoc {
  /** Percent added to the price; below zero lowers it. */
  percent: number;
  /** Prices are rounded to the nearest 1, 5, 10, 50 or 100. */
  roundTo: number;
  /** One company, or all when empty. */
  company?: string | null;
  lensType?: string | null;
  /** The shop's own cost goes up by the same percent too. */
  withCost?: boolean;
  /** First day it holds, yyyy-mm-dd in India. */
  from: string;
  state: 'waiting' | 'done' | 'cancelled' | 'undone';
  by?: string | null;
  appliedAt?: Date | null;
  products?: number;
  createdAt?: Date;
}
export const LensPriceRaise = createFirestoreModel<ILensPriceRaise>('lenspriceraises');

/** One product's prices before and after a raise, so it can be undone. Id: "<raise>_<product>". */
export interface ILensPriceBefore extends BaseDoc {
  raise: string;
  product: string;
  before: any[];
  after: any[];
}
export const LensPriceBefore = createFirestoreModel<ILensPriceBefore>('lenspricebefore');
