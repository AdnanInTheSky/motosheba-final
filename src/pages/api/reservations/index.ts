import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireRoles, writeAuditLog } from '../../../lib/auth';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['buyer', 'seller', 'dealer', 'admin']);
    const filt =
      user.role === 'admin' ? {} : { $or: [{ buyerId: user.id }, { sellerId: user.id }] };
    const items = await db
      .collection('reservations')
      .find(filt)
      .sort({ createdAt: -1 })
      .limit(100)
      .toArray();

    return jsonResponse({ items });
  });

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['buyer', 'seller', 'dealer', 'admin']);
    const body = await readJsonBody(request);

    const lid = toObjectId(body.listingId);
    if (!lid) {
      throw new AppError(400, 'Valid listingId is required');
    }

    const listing = await db.collection('listings').findOne({ _id: lid });
    if (!listing) {
      throw new AppError(404, 'Listing not found');
    }

    const now = utcNow();
    const doc: Record<string, any> = {
      listingId: lid.toHexString(),
      listingTitle: listing.title || '',
      listingPrice: listing.price ?? 0,
      buyerId: user.id,
      buyerName: user.name || '',
      sellerId: listing.sellerId,
      sellerName: listing.sellerName || '',
      preferredDate: sanitize(body.preferredDate, 30),
      notes: sanitize(body.notes, 500),
      depositPaid: false,
      status: 'requested',
      timeline: [{ status: 'requested', note: 'Reservation requested', at: now, by: user.id }],
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('reservations').insertOne(doc);
    doc._id = ins.insertedId;

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'reservation.create',
      targetId: ins.insertedId.toHexString(),
      targetType: 'reservation',
    });

    return jsonResponse({ item: doc }, 201);
  });
