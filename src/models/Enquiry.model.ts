import { createFirestoreModel, BaseDoc } from '../lib/firestoreModel';

/** A question or request left on the website, for the shop to answer. */
export interface IEnquiry extends BaseDoc {
  name: string;
  phone: string;
  /** What it is about, written by the website: "Lens price: Progressive, anti-glare". */
  about: string;
  /** The customer's own words. */
  message?: string;
  /** Photo of a prescription or frame. */
  photoUrl?: string;
  /** Page they were on. */
  page?: string;
  status: 'new' | 'done';
  /** What the shop wrote after the call. */
  note?: string | null;
  doneAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export const Enquiry = createFirestoreModel<IEnquiry>('enquiries');
