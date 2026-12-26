import { Customer } from '../models/Customer.model';

/** Someone marked "Do not contact", or whose number was reported wrong, gets no marketing. */
export const canMessage = (c: { contactPreference?: string | null; phoneInvalid?: boolean | null }): boolean => c.contactPreference !== 'no_contact' && !c.phoneInvalid;

/** Ids of customers who must not be messaged. */
export async function blockedCustomerIds(): Promise<Set<string>> {
  const all = (await Customer.find({}).select('contactPreference phoneInvalid').lean()) as { _id: unknown; contactPreference?: string; phoneInvalid?: boolean }[];
  return new Set(all.filter((c) => !canMessage(c)).map((c) => String(c._id)));
}
