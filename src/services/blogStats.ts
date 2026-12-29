import { FieldValue } from 'firebase-admin/firestore';
import { getDb } from '../lib/firestoreDb';
import { recordReads } from '../lib/readMeter';
import { BlogPost } from '../models/BlogPost.model';

/**
 * Who reads the website's articles. One document per day (`blogstats/2026-12-29`) holds the counts of
 * every article, so a month costs 30 reads however many articles there are. Only counts are kept:
 * nothing about the reader.
 */
export const BLOG_EVENTS = ['open', 'read', 'tap'] as const;
export type BlogEvent = (typeof BLOG_EVENTS)[number];

export const BLOG_SOURCES = ['google', 'search', 'ai', 'social', 'site', 'direct', 'other'] as const;
export type BlogSource = (typeof BLOG_SOURCES)[number];

export interface Counts {
  open: number;
  read: number;
  tap: number;
}
type PostCounts = Partial<Counts> & { from?: Partial<Record<BlogSource, number>> };
export interface DayDoc {
  day: string;
  posts?: Record<string, PostCounts>;
}

const COLLECTION = 'blogstats';
const inIndia = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });
export const dayKey = (d: Date) => inIndia.format(d);

/** `count` days ending on `today`, oldest first. */
export function lastDays(count: number, today: Date): string[] {
  return Array.from({ length: count }, (_, i) => dayKey(new Date(today.getTime() - (count - 1 - i) * 86_400_000)));
}

/** An article is on the website once it is published and its date has come. */
export const isLive = (p: { isPublished?: boolean; publishedAt?: Date | string }, now = new Date()) =>
  !!p.isPublished && (!p.publishedAt || new Date(p.publishedAt) <= now);

// Live articles by link, so that a reader event costs no database read.
let known = new Map<string, string>();
let knownAt = 0;
async function postIdFor(slug: string): Promise<string | undefined> {
  const age = Date.now() - knownAt;
  if (age > 300_000 || (!known.has(slug) && age > 30_000)) {
    const posts = (await BlogPost.find({ isPublished: true }).select('slug isPublished publishedAt').lean()) as any[];
    known = new Map(posts.filter((p) => isLive(p)).map((p) => [p.slug, String(p._id)]));
    knownAt = Date.now();
  }
  return known.get(slug);
}

/** False when no such article is live. */
export async function recordBlogEvent(slug: string, event: BlogEvent, source: BlogSource): Promise<boolean> {
  const id = await postIdFor(slug);
  if (!id) return false;
  const one = FieldValue.increment(1);
  const day = dayKey(new Date());
  await getDb()
    .collection(COLLECTION)
    .doc(day)
    .set({ day, posts: { [id]: { [event]: one, ...(event === 'open' ? { from: { [source]: one } } : {}) } } }, { merge: true });
  return true;
}

const zero = (): Counts => ({ open: 0, read: 0, tap: 0 });
const add = (to: Counts, c: Partial<Counts>) => {
  for (const e of BLOG_EVENTS) to[e] += c[e] ?? 0;
};

/** Totals per day and per article for the days asked, and the totals of the same number of days before. */
export function summarise(docs: DayDoc[], days: string[]) {
  const byDay = new Map(docs.map((d) => [d.day, d.posts ?? {}]));
  const total = zero();
  const before = zero();
  const from: Partial<Record<BlogSource, number>> = {};
  const posts: Record<string, Counts & { from: Partial<Record<BlogSource, number>> }> = {};
  const daily = days.map((day) => {
    const sum = zero();
    for (const [id, c] of Object.entries(byDay.get(day) ?? {})) {
      add(sum, c);
      const p = (posts[id] ??= { ...zero(), from: {} });
      add(p, c);
      for (const [s, n] of Object.entries(c.from ?? {}) as [BlogSource, number][]) {
        p.from[s] = (p.from[s] ?? 0) + n;
        from[s] = (from[s] ?? 0) + n;
      }
    }
    add(total, sum);
    return { day, ...sum };
  });
  const asked = new Set(days);
  for (const d of docs) if (!asked.has(d.day)) for (const c of Object.values(d.posts ?? {})) add(before, c);
  return { total, before, from, daily, posts };
}

export async function getBlogStats(count: number) {
  const all = lastDays(count * 2, new Date());
  const col = getDb().collection(COLLECTION);
  const snaps = await getDb().getAll(...all.map((d) => col.doc(d)));
  recordReads(COLLECTION, snaps.length);
  return summarise(snaps.filter((s) => s.exists).map((s) => s.data() as DayDoc), all.slice(count));
}
