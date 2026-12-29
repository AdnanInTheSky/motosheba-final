import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../lib/api-response';
import { requireRoles, writeAuditLog } from '../../lib/auth';
import { getDb } from '../../lib/mongodb';
import { toObjectId, utcNow } from '../../lib/serializers';
import { sanitize } from '../../lib/validation';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['buyer', 'seller', 'dealer', 'admin']);
    const filt =
      user.role === 'admin' ? {} : { $or: [{ buyerId: user.id }, { sellerId: user.id }] };
    const items = await db
      .collection('inquiries')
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
    const message = sanitize(body.message, 1000);
    if (!lid || !message) {
      throw new AppError(400, 'Valid listingId and message are required');
    }

    const listing = await db.collection('listings').findOne({ _id: lid });
    if (!listing) {
      throw new AppError(404, 'Listing not found');
    }

    const now = utcNow();
    const doc: Record<string, any> = {
      listingId: lid.toHexString(),
      listingTitle: listing.title || '',
      buyerId: user.id,
      buyerName: user.name || '',
      buyerPhone: user.phone || '',
      sellerId: listing.sellerId,
      sellerName: listing.sellerName || '',
      message,
      reply: null,
      status: 'open',
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('inquiries').insertOne(doc);
    doc._id = ins.insertedId;

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'inquiry.create',
      targetId: ins.insertedId.toHexString(),
      targetType: 'inquiry',
    });

    return jsonResponse({ item: doc }, 201);
  });

export const PATCH: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['buyer', 'seller', 'dealer', 'admin']);
    const body = await readJsonBody(request);

    const iid = toObjectId(body.id);
    if (!iid) {
      throw new AppError(400, 'Valid inquiry id is required');
    }

    const inq = await db.collection('inquiries').findOne({ _id: iid });
    if (!inq) {
      throw new AppError(404, 'Inquiry not found');
    }
    if (user.role !== 'admin' && user.id !== inq.buyerId && user.id !== inq.sellerId) {
      throw new AppError(403, 'Forbidden');
    }

    const updates: Record<string, any> = { updatedAt: utcNow() };
    if ('reply' in body) {
      updates.reply = sanitize(body.reply, 1000);
      updates.status = 'replied';
    }
    if (body.status === 'open' || body.status === 'replied' || body.status === 'closed') {
      updates.status = body.status;
    }

    await db.collection('inquiries').updateOne({ _id: iid }, { $set: updates });
    return jsonResponse({ ok: true });
  });
