import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { getAccessibleGarageIds, requireRoles, writeAuditLog } from '../../../lib/auth';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { clampNumber, sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['buyer', 'seller', 'garage', 'admin']);

    const filt: Record<string, any> = {};
    if (user.role === 'garage') {
      const gids = await getAccessibleGarageIds(db, user);
      filt.garageId = { $in: gids };
    } else if (user.role !== 'admin') {
      filt.buyerId = user.id;
    }

    const items = await db
      .collection('bookings')
      .find(filt)
      .sort({ createdAt: -1 })
      .limit(100)
      .toArray();

    return jsonResponse({ items });
  });

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['buyer', 'seller', 'garage', 'admin']);
    const body = await readJsonBody(request);

    const gid = toObjectId(body.garageId);
    if (!gid) {
      throw new AppError(400, 'Valid garageId is required');
    }
    const garage = await db.collection('garages').findOne({ _id: gid });
    if (!garage) {
      throw new AppError(404, 'Garage not found');
    }

    const now = utcNow();
    const doc: Record<string, any> = {
      garageId: gid.toHexString(),
      garageName: garage.name || '',
      buyerId: user.id,
      buyerName: user.name || '',
      buyerPhone: sanitize(body.phone, 30) || user.phone || '',
      vehicleId: sanitize(body.vehicleId, 60) || null,
      vehicleInfo: sanitize(body.vehicleInfo, 160),
      serviceName: sanitize(body.serviceName, 120) || 'General Service',
      price: Math.round(clampNumber(body.price, 0, 5_000_000, 0)),
      slot: sanitize(body.slot, 80),
      notes: sanitize(body.notes, 500),
      status: 'scheduled',
      quotation: null,
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('bookings').insertOne(doc);
    doc._id = ins.insertedId;

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'booking.create',
      targetId: ins.insertedId.toHexString(),
      targetType: 'booking',
    });

    return jsonResponse({ item: doc }, 201);
  });
