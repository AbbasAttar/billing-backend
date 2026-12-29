import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchGoogleRating } from '../src/services/googleRating.service';

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe('fetchGoogleRating', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('GOOGLE_PLACES_API_KEY', 'test-key');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('returns the rating and asks Google again on every call', async () => {
    fetchMock.mockImplementation(async () => reply(200, { rating: 4.5, userRatingCount: 12, googleMapsUri: 'https://maps.google.com/?cid=1' }));
    expect(await fetchGoogleRating()).toEqual({ rating: 4.5, count: 12, mapsUrl: 'https://maps.google.com/?cid=1' });
    await fetchGoogleRating();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps the key out of the address', async () => {
    fetchMock.mockImplementation(async () => reply(200, { rating: 4.5, userRatingCount: 12, googleMapsUri: 'x' }));
    await fetchGoogleRating();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).not.toContain('test-key');
    expect(init.headers['X-Goog-Api-Key']).toBe('test-key');
  });

  it('fails when the key is missing, Google refuses, or there is no rating', async () => {
    fetchMock.mockImplementation(async () => reply(403, { error: 'denied' }));
    await expect(fetchGoogleRating()).rejects.toThrow('403');
    fetchMock.mockImplementation(async () => reply(200, {}));
    await expect(fetchGoogleRating()).rejects.toThrow('no rating');
    vi.stubEnv('GOOGLE_PLACES_API_KEY', '');
    await expect(fetchGoogleRating()).rejects.toThrow('not set');
  });
});
