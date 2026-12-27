import { createFirestoreModel, BaseDoc } from '../lib/firestoreModel';

export const EXPENSE_LOG_CATEGORIES = ['home', 'staff_snacks', 'fitting', 'vendor', 'utility', 'running'] as const;
/** cheque: set by clearing a logged cheque (see Cheque.model), not picked by hand */
export const EXPENSE_LOG_METHODS = ['cash', 'upi', 'card', 'bank_transfer', 'cheque'] as const;

export type ExpenseLogCategory = typeof EXPENSE_LOG_CATEGORIES[number];
export type ExpenseLogMethod = typeof EXPENSE_LOG_METHODS[number];

/**
 * Where an entry came from. Manual entries have none; payments made from a recurring bill or a
 * vendor account point back so deleting the entry can undo its effect there.
 */
export interface ExpenseLogSource {
  kind: 'recurring' | 'vendor';
  id: string;
  name: string;
  /** recurring only: the bill cycle the payment went to, and whether it finished that installment */
  cycle?: number;
  completedInstallment?: boolean;
  /** recurring only: index of the bill part paid (split bills) */
  part?: number;
  /** vendor only: the matching VendorTxn */
  txnId?: string;
  /** vendor only: the bill written with it, when linked as bought and paid */
  billTxnId?: string;
  /** vendor only: the type it had before it was linked by hand, put back when unlinked */
  linkedFrom?: ExpenseLogCategory;
}

export interface IExpenseLog extends BaseDoc {
  date: Date;
  category: ExpenseLogCategory;
  amount: number;
  note?: string;
  paymentMethod: ExpenseLogMethod;
  source?: ExpenseLogSource;
  /** cash taken out of the shop counter drawer; the counter page deducts it from drawer cash */
  fromCounter?: boolean;
  /** personal / business, copied from the bill a payment was made against */
  scope?: 'business' | 'personal';
  /** the cheque this entry was written for when it cleared; deleting the entry puts the cheque back to pending */
  chequeId?: string;
  /** _id of the old `expenses` document this entry was copied from (importOldExpenses script) */
  importedFrom?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export const ExpenseLog = createFirestoreModel<IExpenseLog>('expenselogs', { mirror: true });
