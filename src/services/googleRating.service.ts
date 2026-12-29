/** Attarwala Optical House on Google Maps. Google allows a place ID to be stored; the rating itself may not be. */
const SHOP_PLACE_ID = 'ChIJh87vqe4dYTkRUD4l8OeIIjE';

export interface GoogleRating {
  rating: number;
  count: number;
  mapsUrl: string;
}

/**
 * The shop's current rating, asked from Google on every call.
 * Do not save or cache the result: Google's Places policy forbids storing ratings
 * (developers.google.com/maps/documentation/places/web-service/policies).
 */
export async function fetchGoogleRating(): Promise<GoogleRating> {
  const key = process.env.GOOGLE_PLACES_API_KEY;
  if (!key) throw new Error('GOOGLE_PLACES_API_KEY is not set');

  const placeId = process.env.GOOGLE_PLACE_ID || SHOP_PLACE_ID;
  const res = await fetch(`https://places.googleapis.com/v1/places/${placeId}`, {
    headers: {
      'X-Goog-Api-Key': key,
      'X-Goog-FieldMask': 'rating,userRatingCount,googleMapsUri',
    },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Places API ${res.status}: ${body.slice(0, 300)}`);
  }

  const place = (await res.json()) as { rating?: number; userRatingCount?: number; googleMapsUri?: string };
  if (!place.rating || !place.userRatingCount || !place.googleMapsUri) {
    throw new Error('Places API returned no rating for this place');
  }
  return { rating: place.rating, count: place.userRatingCount, mapsUrl: place.googleMapsUri };
}
