import { cleanPhone, words } from './webOrder';

export interface NewEnquiry { name: string; phone: string; about: string; message?: string; photoUrl?: string; page?: string }

/** Only photos saved by our own upload address are kept, so nobody can plant a link in the admin. */
const OUR_PHOTO = /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/[\w.-]+\/o\/rx-uploads%2F[\w%.-]+\?alt=media&token=[\w-]+$/;

/** What the customer sent, or what is wrong with it in words for them. */
export function readEnquiry(raw: any): { enquiry: NewEnquiry } | { problem: string; field: string } {
  const name = words(raw?.name, 80);
  const phone = cleanPhone(raw?.phone);
  if (name.length < 2) return { field: 'name', problem: 'Please type your name.' };
  if (!phone) return { field: 'phone', problem: 'Please type a 10-digit mobile number.' };
  const message = words(raw?.message, 1000);
  const page = words(raw?.page, 200);
  return {
    enquiry: {
      name,
      phone,
      about: words(raw?.about, 300) || 'Question',
      ...(message ? { message } : {}),
      ...(page.startsWith('/') ? { page } : {}),
      ...(typeof raw?.photoUrl === 'string' && OUR_PHOTO.test(raw.photoUrl) ? { photoUrl: raw.photoUrl } : {}),
    },
  };
}
