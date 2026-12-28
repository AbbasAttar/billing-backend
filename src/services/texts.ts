/** A customer message in every language: Hindi in English letters, English, and Gujarati in its own letters. */
export interface Texts {
  hi: string;
  en: string;
  gu: string;
}

export const SIGN_GU = 'અત્તરવાલા ઓપ્ટિકલ હાઉસ, દાહોદ';

const KIND_GU: Record<string, string> = { attar: 'અત્તર', perfume: 'પરફ્યુમ', bakhoor: 'બખૂર', 'body spray': 'બોડી સ્પ્રે' };
/** What they buy, in Gujarati; an unknown kind stays as it is written. */
export const kindGu = (kind: string) => KIND_GU[kind] ?? kind;
