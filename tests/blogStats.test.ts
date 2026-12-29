import { describe, expect, it } from 'vitest';
import { dayKey, isLive, lastDays, summarise } from '../src/services/blogStats';

describe('blog reader counts', () => {
  it('uses the day in India', () => {
    expect(dayKey(new Date('2026-12-29T18:29:00Z'))).toBe('2026-12-29');
    expect(dayKey(new Date('2026-12-29T18:31:00Z'))).toBe('2026-12-30');
    expect(lastDays(3, new Date('2027-01-01T06:00:00Z'))).toEqual(['2026-12-30', '2026-12-31', '2027-01-01']);
  });

  it('adds up days, articles and where readers came from, and keeps the days before apart', () => {
    const r = summarise(
      [
        { day: '2026-12-27', posts: { a: { open: 9, read: 1 } } },
        { day: '2026-12-29', posts: { a: { open: 4, read: 2, from: { google: 3, ai: 1 } }, b: { open: 1, tap: 1, from: { google: 1 } } } },
        { day: '2026-12-30', posts: { a: { open: 2, from: { direct: 2 } } } },
      ],
      ['2026-12-29', '2026-12-30'],
    );
    expect(r.total).toEqual({ open: 7, read: 2, tap: 1 });
    expect(r.before).toEqual({ open: 9, read: 1, tap: 0 });
    expect(r.from).toEqual({ google: 4, ai: 1, direct: 2 });
    expect(r.daily).toEqual([{ day: '2026-12-29', open: 5, read: 2, tap: 1 }, { day: '2026-12-30', open: 2, read: 0, tap: 0 }]);
    expect(r.posts.a).toEqual({ open: 6, read: 2, tap: 0, from: { google: 3, ai: 1, direct: 2 } });
  });

  it('shows an article only when it is published and its day has come', () => {
    const now = new Date('2026-12-29T06:00:00Z');
    expect(isLive({ isPublished: true, publishedAt: '2026-12-29T00:30:00Z' }, now)).toBe(true);
    expect(isLive({ isPublished: true, publishedAt: '2026-12-30T00:30:00Z' }, now)).toBe(false);
    expect(isLive({ isPublished: true }, now)).toBe(true);
    expect(isLive({ isPublished: false }, now)).toBe(false);
  });
});
