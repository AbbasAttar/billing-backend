import { createFirestoreModel, BaseDoc } from '../lib/firestoreModel';

/** A call the owner adds by hand: anyone, any day, with what to remember. */
export interface IManualCall extends BaseDoc {
  customer?: string | null;
  name: string;
  phone?: string;
  reason: string;
  note?: string;
  /** Day to call, YYYY-MM-DD in India time. */
  dueDay: string;
  status: 'open' | 'done';
  outcome?: string | null;
  /** What they said. */
  answerNote?: string | null;
  noAnswerCount?: number;
  doneAt?: Date | null;
  createdBy?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export const ManualCall = createFirestoreModel<IManualCall>('manualcalls');
