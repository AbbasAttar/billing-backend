import { expect, it, vi } from 'vitest';

const people = [
  { _id: 'a' }, { _id: 'b', contactPreference: 'no_contact' }, { _id: 'c', phoneInvalid: true }, { _id: 'd', contactPreference: 'whatsapp' },
];
vi.mock('../src/models/Customer.model', () => ({ Customer: { find: () => ({ select: () => ({ lean: async () => people }) }) } }));

it('leaves out people who said stop and wrong numbers, and nobody else', async () => {
  const { blockedCustomerIds, canMessage } = await import('../src/services/contactable');
  expect([...(await blockedCustomerIds())].sort()).toEqual(['b', 'c']);
  expect(canMessage({})).toBe(true);
  expect(canMessage({ contactPreference: 'no_contact' })).toBe(false);
});
