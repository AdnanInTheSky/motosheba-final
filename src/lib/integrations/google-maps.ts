// src/lib/integrations/google-maps.ts — Geolocation, Haversine & Google Maps / BD Gazetteer fallback
import { config } from '../config';

export const BD_CITY_COORDS: Record<string, { lat: number; lng: number; label: string }> = {
  dhaka: { lat: 23.8103, lng: 90.4125, label: 'Dhaka' },
  gulshan: { lat: 23.7925, lng: 90.4078, label: 'Gulshan, Dhaka' },
  banani: { lat: 23.7937, lng: 90.4066, label: 'Banani, Dhaka' },
  tejgaon: { lat: 23.7639, lng: 90.4006, label: 'Tejgaon, Dhaka' },
  dhanmondi: { lat: 23.7461, lng: 90.3742, label: 'Dhanmondi, Dhaka' },
  uttara: { lat: 23.8759, lng: 90.3795, label: 'Uttara, Dhaka' },
  mirpur: { lat: 23.8223, lng: 90.3654, label: 'Mirpur, Dhaka' },
  chattogram: { lat: 22.3569, lng: 91.7832, label: 'Chattogram' },
  chittagong: { lat: 22.3569, lng: 91.7832, label: 'Chattogram' },
  agrabad: { lat: 22.3237, lng: 91.8124, label: 'Agrabad, Chattogram' },
  sylhet: { lat: 24.8949, lng: 91.8687, label: 'Sylhet' },
  rajshahi: { lat: 24.3745, lng: 88.6042, label: 'Rajshahi' },
  khulna: { lat: 22.8456, lng: 89.5403, label: 'Khulna' },
};

export function getGoogleMapsConfig() {
  const apiKey = config.GOOGLE_MAPS_API_KEY.trim();
  const hasLive = Boolean(apiKey);
  return {
    apiKey: hasLive ? apiKey : '',
    hasLiveKey: hasLive,
    mode: hasLive ? 'google_maps_platform' : 'openstreetmap_leaflet_fallback',
  };
}

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const r = 6371.0;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(r * c * 100) / 100;
}

export async function geocodeLocation(
  query: string
): Promise<{ lat: number; lng: number; label: string; source: string } | null> {
  const q = (query || '').trim().toLowerCase();
  if (!q) return null;
  for (const [key, val] of Object.entries(BD_CITY_COORDS)) {
    if (q.includes(key) || key.includes(q)) {
      return { ...val, source: 'local_bd_gazetteer' };
    }
  }

  const cfg = getGoogleMapsConfig();
  if (!cfg.hasLiveKey) return null;

  try {
    const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(
      `${query}, Bangladesh`
    )}&key=${encodeURIComponent(cfg.apiKey)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    const data: Record<string, any> = await res.json().catch(() => ({}));
    if (data.status === 'OK' && Array.isArray(data.results) && data.results.length > 0) {
      const top = data.results[0];
      const loc = top.geometry.location;
      return {
        lat: loc.lat,
        lng: loc.lng,
        label: top.formatted_address || query,
        source: 'google_maps_geocode',
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function buildDirectionsUrl(
  destLat: number,
  destLng: number,
  originLat?: number | null,
  originLng?: number | null
): string {
  const base = `https://www.google.com/maps/dir/?api=1&destination=${destLat},${destLng}&travelmode=driving`;
  if (originLat != null && originLng != null) {
    return `${base}&origin=${originLat},${originLng}`;
  }
  return base;
}
