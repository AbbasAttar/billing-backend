import { describe, expect, it } from 'vitest';
import { readEnquiry } from '../src/services/enquiry';

const photo = 'https://firebasestorage.googleapis.com/v0/b/shop.appspot.com/o/rx-uploads%2F2026-12-30%2Fabc-1.webp?alt=media&token=abc-123';

describe('website enquiry', () => {
  it('keeps what the shop needs and cleans the number', () => {
    expect(readEnquiry({ name: ' Asha  P ', phone: '+91 98765 43210', about: 'Lens price: Progressive', message: 'For my mother', page: '/lenses', photoUrl: photo })).toEqual({
      enquiry: { name: 'Asha P', phone: '9876543210', about: 'Lens price: Progressive', message: 'For my mother', page: '/lenses', photoUrl: photo },
    });
  });
  it('asks again for a missing name or a wrong number', () => {
    expect(readEnquiry({ phone: '9876543210' })).toMatchObject({ field: 'name' });
    expect(readEnquiry({ name: 'Asha', phone: '12345' })).toMatchObject({ field: 'phone' });
    expect(readEnquiry(undefined)).toMatchObject({ field: 'name' });
  });
  it('drops links that are not our own photos or pages', () => {
    const read = readEnquiry({ name: 'Asha', phone: '9876543210', photoUrl: 'https://bad.example/x.png', page: 'https://bad.example' });
    expect(read).toEqual({ enquiry: { name: 'Asha', phone: '9876543210', about: 'Question' } });
  });
});
