import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { getOptionalUser, requireRoles, writeAuditLog } from '../../../lib/auth';
import { BD_CITY_COORDS } from '../../../lib/integrations/google-maps';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { sanitize } from '../../../lib/validation';

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const url = new URL(request.url);
    const id = url.searchParams.get('id');
    const city = url.searchParams.get('city');
    const mine = url.searchParams.get('mine');

    if (id) {
      const oid = toObjectId(id);
      if (!oid) throw new AppError(400, 'Invalid garage ID');
      const item = await db.collection('garages').findOne({ _id: oid });
      if (!item) throw new AppError(404, 'Garage not found');
      return jsonResponse({ item });
    }

    const filt: Record<string, any> = {};
    if (mine === 'true') {
      const user = await getOptionalUser(request, db);
      if (!user || !['garage', 'admin'].includes(user.role)) {
        throw new AppError(403, 'Requires role: garage, admin');
      }
      if (user.role !== 'admin') {
        filt.ownerId = user.id;
      }
    }
    if (city) {
      filt.city = { $regex: escapeRegex(sanitize(city, 60)), $options: 'i' };
    }

    const items = await db
      .collection('garages')
      .find(filt)
      .sort({ rating: -1 })
      .limit(100)
      .toArray();

    return jsonResponse({ items });
  });

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['garage', 'admin']);
    const body = await readJsonBody(request);

    const name = sanitize(body.name, 140);
    const city = sanitize(body.city, 60) || 'Dhaka';
    if (!name) {
      throw new AppError(400, 'Garage name is required');
    }

    const cityCoords = BD_CITY_COORDS[city.toLowerCase()] ?? BD_CITY_COORDS.dhaka;
    const rawLoc =
      body.location && typeof body.location === 'object' && !Array.isArray(body.location)
        ? body.location
        : {};
    const lat = Number(rawLoc.lat) || cityCoords.lat;
    const lng = Number(rawLoc.lng) || cityCoords.lng;

    const services = Array.isArray(body.services) ? body.services : [];
    const now = utcNow();
    const doc: Record<string, any> = {
      ownerId: user.id,
      name,
      city,
      address: sanitize(body.address, 240),
      location: {
        lat,
        lng,
        area: sanitize(rawLoc.area, 80) || city,
      },
      phone: sanitize(body.phone, 30) || user.phone || '',
      verified: user.role === 'admin',
      rating: 4.5,
      services,
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('garages').insertOne(doc);
    doc._id = ins.insertedId;

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'garage.create',
      targetId: ins.insertedId.toHexString(),
      targetType: 'garage',
    });

    return jsonResponse({ item: doc }, 201);
  });
