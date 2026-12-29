/**
 * Tells Bing and the other IndexNow search engines about a new or changed page at once. Several AI
 * tools look things up through Bing. The key is public by design: the website serves it at /<key>.txt.
 */
const SITE = 'https://attarwalaopticalhouse.com';
const KEY = '7c1f4e0ab6d94c5f9e2d83b1a60f5e47';

export async function announcePages(paths: string[]): Promise<void> {
  if (!process.env.K_SERVICE || paths.length === 0) return; // only from the live server
  try {
    const res = await fetch('https://api.indexnow.org/indexnow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host: new URL(SITE).host, key: KEY, urlList: paths.map((p) => SITE + p) }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) console.warn('[IndexNow]', res.status);
  } catch (err) {
    console.warn('[IndexNow]', err instanceof Error ? err.message : err);
  }
}
