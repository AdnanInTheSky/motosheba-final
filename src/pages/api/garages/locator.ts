import type { APIRoute } from 'astro';
import { handleApi, jsonResponse } from '../../../lib/api-response';
import {
  BD_CITY_COORDS,
  buildDirectionsUrl,
  geocodeLocation,
  getGoogleMapsConfig,
  haversineKm,
} from '../../../lib/integrations/google-maps';
import { getDb } from '../../../lib/mongodb';
import { utcNow } from '../../../lib/serializers';
import { sanitize } from '../../../lib/validation';

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseOptionalFloat(raw: string | null): number | null {
  if (raw === null || raw.trim() === '') return null;
  const num = Number(raw);
  return Number.isFinite(num) ? num : null;
}

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const url = new URL(request.url);
    const lat = parseOptionalFloat(url.searchParams.get('lat'));
    const lng = parseOptionalFloat(url.searchParams.get('lng'));
    const q = url.searchParams.get('q');
    const city = url.searchParams.get('city');
    const verifiedOnly = url.searchParams.get('verifiedOnly');
    const service = url.searchParams.get('service');
    const radiusKm = parseOptionalFloat(url.searchParams.get('radiusKm'));

    let origin: { lat: number; lng: number; label: string; source: string } | null = null;
    if (lat !== null && lng !== null) {
      origin = { lat, lng, label: 'Current GPS Location', source: 'browser_gps' };
    } else if (q) {
      origin = await geocodeLocation(q);
    } else if (city) {
      origin = await geocodeLocation(city);
    }

    const filt: Record<string, any> = {};
    if (city) {
      filt.city = { $regex: escapeRegex(sanitize(city, 60)), $options: 'i' };
    }
    if (verifiedOnly === 'true') {
      filt.verified = true;
    }
    if (service) {
      filt['services.name'] = { $regex: escapeRegex(sanitize(service, 80)), $options: 'i' };
    }

    const garages = await db.collection('garages').find(filt).limit(100).toArray();
    const todayStr = utcNow().toISOString().slice(0, 10);

    const results: Array<Record<string, any>> = [];
    for (const g of garages) {
      const gid = g._id.toHexString();
      const loc = g.location || {};
      let gLat = loc.lat;
      let gLng = loc.lng;
      if (gLat == null || gLng == null) {
        const fallback = BD_CITY_COORDS[String(g.city || 'dhaka').toLowerCase()] ?? BD_CITY_COORDS.dhaka;
        gLat = fallback.lat;
        gLng = fallback.lng;
      }

      const numLat = Number(gLat);
      const numLng = Number(gLng);
      const distKm = origin ? haversineKm(origin.lat, origin.lng, numLat, numLng) : null;
      if (radiusKm !== null && distKm !== null && distKm > radiusKm) {
        continue;
      }

      const [baysCount, bookedToday] = await Promise.all([
        db.collection('serviceBays').countDocuments({ garageId: gid, active: { $ne: false } }),
        db.collection('appointments').countDocuments({
          garageId: gid,
          date: todayStr,
          status: { $in: ['pending', 'confirmed'] },
        }),
      ]);
      const totalBays = baysCount > 0 ? baysCount : 3;
      const openSlotsToday = Math.max(0, totalBays * 8 - bookedToday);

      results.push({
        ...g,
        location: {
          lat: numLat,
          lng: numLng,
          area: loc.area || g.city || 'Dhaka',
        },
        distanceKm: distKm,
        openSlotsToday,
        directionsUrl: buildDirectionsUrl(
          numLat,
          numLng,
          origin ? origin.lat : null,
          origin ? origin.lng : null
        ),
      });
    }

    if (origin) {
      results.sort((a, b) => {
        const da = a.distanceKm != null ? a.distanceKm : 99999;
        const dbVal = b.distanceKm != null ? b.distanceKm : 99999;
        if (da !== dbVal) return da - dbVal;
        return (b.rating || 0) - (a.rating || 0);
      });
    } else {
      results.sort((a, b) => {
        const va = a.verified ? 0 : 1;
        const vb = b.verified ? 0 : 1;
        if (va !== vb) return va - vb;
        return (b.rating || 0) - (a.rating || 0);
      });
    }

    return jsonResponse({
      mapsConfig: getGoogleMapsConfig(),
      origin,
      total: results.length,
      items: results,
    });
  });
