import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../lib/api-response';
import { requireAuth, writeAuditLog } from '../../lib/auth';
import { getDb } from '../../lib/mongodb';
import { toObjectId, utcNow } from '../../lib/serializers';
import { clampNumber, sanitize } from '../../lib/validation';

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const url = new URL(request.url);
    const category = url.searchParams.get('category');
    const search = url.searchParams.get('search');

    const filt: Record<string, any> = {};
    if (category) {
      filt.category = sanitize(category, 40);
    }
    if (search) {
      const rx = { $regex: escapeRegex(sanitize(search, 80)), $options: 'i' };
      filt.$or = [{ title: rx }, { compatibleModels: rx }, { description: rx }];
    }

    const items = await db
      .collection('usedParts')
      .find(filt)
      .sort({ createdAt: -1 })
      .limit(60)
      .toArray();

    return jsonResponse({ items });
  });

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);

    const title = sanitize(body.title, 160);
    const askingPrice = Math.round(clampNumber(body.askingPrice, 100, 10_000_000, 0));
    if (!title || askingPrice <= 0) {
      throw new AppError(400, 'title and valid askingPrice are required');
    }

    const now = utcNow();
    const doc: Record<string, any> = {
      sellerId: user.id,
      sellerName: user.name || '',
      sellerVerified: Boolean(user.verified),
      title,
      category: sanitize(body.category, 40) || 'General',
      compatibleModels: sanitize(body.compatibleModels, 200),
      conditionGrade: sanitize(body.conditionGrade, 20) || 'Grade A',
      city: sanitize(body.city, 60) || 'Dhaka',
      askingPrice,
      highestBid: 0,
      highestBidderId: null,
      highestBidderName: null,
      bids: [],
      status: 'open',
      description: sanitize(body.description, 1000),
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('usedParts').insertOne(doc);
    doc._id = ins.insertedId;

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'used_part.create',
      targetId: ins.insertedId.toHexString(),
      targetType: 'usedPart',
    });

    return jsonResponse({ item: doc }, 201);
  });

export const PATCH: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);

    const pid = toObjectId(body.id);
    const action = sanitize(body.action, 30);
    if (!pid) {
      throw new AppError(400, 'Valid part id is required');
    }

    const part = await db.collection('usedParts').findOne({ _id: pid });
    if (!part) {
      throw new AppError(404, 'Part not found');
    }

    const now = utcNow();

    if (action === 'bid') {
      if (part.status !== 'open') {
        throw new AppError(400, 'Bidding is closed for this part');
      }
      const amount = Math.round(clampNumber(body.amount, 100, 10_000_000, 0));
      const minBid = Math.max(Math.trunc(Number(part.highestBid || 0)) + 100, 100);
      if (amount < minBid) {
        throw new AppError(400, `Bid must be at least BDT ${minBid}`);
      }
      const bidEntry = {
        bidderId: user.id,
        bidderName: user.name || '',
        amount,
        at: now,
      };
      await db.collection('usedParts').updateOne(
        { _id: pid },
        {
          $set: {
            highestBid: amount,
            highestBidderId: user.id,
            highestBidderName: user.name || '',
            updatedAt: now,
          },
          $push: { bids: bidEntry as any },
        }
      );
    } else if (action === 'accept_bid') {
      if (part.sellerId !== user.id && user.role !== 'admin') {
        throw new AppError(403, 'Only the seller or admin can accept a bid');
      }
      if (!part.highestBidderId) {
        throw new AppError(400, 'No bids available to accept');
      }
      await db
        .collection('usedParts')
        .updateOne({ _id: pid }, { $set: { status: 'sold', updatedAt: now } });
    } else {
      throw new AppError(400, "Unsupported action (expected 'bid' or 'accept_bid')");
    }

    const updated = await db.collection('usedParts').findOne({ _id: pid });
    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: `used_part.${action}`,
      targetId: pid.toHexString(),
      targetType: 'usedPart',
    });

    return jsonResponse({ item: updated });
  });
