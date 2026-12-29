import crypto from 'node:crypto';
import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { getOptionalUser, requireRoles, writeAuditLog } from '../../../lib/auth';
import { getDb } from '../../../lib/mongodb';
import { utcNow } from '../../../lib/serializers';
import { clampNumber, sanitize } from '../../../lib/validation';

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await getOptionalUser(request, db);
    const url = new URL(request.url);
    const sp = url.searchParams;

    const mine = sp.get('mine');
    const sellerId = sp.get('sellerId');
    const includeAll = sp.get('includeAll');
    const status = sp.get('status');
    const make = sp.get('make');
    const condition = sp.get('condition');
    const bodyType = sp.get('bodyType');
    const city = sp.get('city');
    const minPriceRaw = sp.get('minPrice');
    const maxPriceRaw = sp.get('maxPrice');
    const search = sp.get('search');
    const page = sp.get('page') ?? '1';
    const limit = sp.get('limit') ?? '12';
    const sort = sp.get('sort');

    const filt: Record<string, any> = {};
    if (mine === 'true') {
      if (!user || !['seller', 'dealer', 'admin'].includes(user.role)) {
        throw new AppError(403, 'Requires role: seller, dealer, admin');
      }
      filt.sellerId = user.id;
    } else {
      if (sellerId) {
        filt.sellerId = sanitize(sellerId, 60);
      }
      if (includeAll === 'true' && user && user.role === 'admin') {
        if (status) {
          filt.status = sanitize(status, 30);
        }
      } else {
        filt.status = status && user && user.role === 'admin' ? sanitize(status, 30) : 'approved';
      }
    }

    if (make) {
      filt.make = { $regex: escapeRegex(sanitize(make, 60)), $options: 'i' };
    }
    if (condition) {
      filt.condition = sanitize(condition, 30);
    }
    if (bodyType) {
      filt.bodyType = sanitize(bodyType, 40);
    }
    if (city) {
      filt.city = { $regex: escapeRegex(sanitize(city, 60)), $options: 'i' };
    }

    const minPrice =
      minPriceRaw !== null && minPriceRaw !== '' && Number.isFinite(Number(minPriceRaw))
        ? Number(minPriceRaw)
        : null;
    const maxPrice =
      maxPriceRaw !== null && maxPriceRaw !== '' && Number.isFinite(Number(maxPriceRaw))
        ? Number(maxPriceRaw)
        : null;

    if (minPrice !== null || maxPrice !== null) {
      const priceQ: Record<string, number> = {};
      if (minPrice !== null) priceQ.$gte = minPrice;
      if (maxPrice !== null) priceQ.$lte = maxPrice;
      filt.price = priceQ;
    }

    if (search) {
      const rx = { $regex: escapeRegex(sanitize(search, 80)), $options: 'i' };
      filt.$or = [{ title: rx }, { make: rx }, { model: rx }, { city: rx }, { description: rx }];
    }

    const sortMap: Record<string, Record<string, 1 | -1>> = {
      price_asc: { price: 1 },
      price_desc: { price: -1 },
      year_desc: { year: -1 },
      newest: { createdAt: -1 },
    };
    const sortSpec = sortMap[sort || 'newest'] ?? { createdAt: -1 };

    const pageNum = Math.trunc(clampNumber(page, 1, 500, 1));
    const limitNum = Math.trunc(clampNumber(limit, 1, 60, 12));

    const total = await db.collection('listings').countDocuments(filt);
    const items = await db
      .collection('listings')
      .find(filt)
      .sort(sortSpec)
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum)
      .toArray();

    return jsonResponse({
      items,
      total,
      page: pageNum,
      pages: Math.max(1, Math.ceil(total / limitNum)),
    });
  });

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['seller', 'dealer', 'admin']);
    const body = await readJsonBody(request);

    const title = sanitize(body.title, 160);
    const make = sanitize(body.make, 60);
    const model = sanitize(body.model, 80);
    const price = Math.round(clampNumber(body.price, 50_000, 500_000_000, 0));
    if (!title || !make || !model || price <= 0) {
      throw new AppError(400, 'title, make, model, and valid price are required');
    }

    const chassisNo = sanitize(body.chassisNo, 80).toUpperCase();
    let duplicateFlagged = false;
    if (chassisNo) {
      const dup = await db
        .collection('listings')
        .findOne({ chassisNo, status: { $ne: 'rejected' } });
      if (dup) {
        duplicateFlagged = true;
      }
    }

    const now = utcNow();
    const doc: Record<string, any> = {
      title,
      make,
      model,
      year: Math.trunc(clampNumber(body.year, 1985, 2030, 2020)),
      price,
      condition: sanitize(body.condition, 30) || 'reconditioned',
      bodyType: sanitize(body.bodyType, 40) || 'Sedan',
      fuelType: sanitize(body.fuelType, 40) || 'Hybrid',
      transmission: sanitize(body.transmission, 40) || 'Automatic',
      engineCc: Math.trunc(clampNumber(body.engineCc, 50, 8000, 1500)),
      mileageKm: Math.trunc(clampNumber(body.mileageKm, 0, 1_500_000, 0)),
      city: sanitize(body.city, 60) || 'Dhaka',
      chassisNo: chassisNo || `MS-CHS-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      imageUrl: sanitize(body.imageUrl, 500) || '/images/car-sedan.jpg',
      description: sanitize(body.description, 2000),
      sellerId: user.id,
      sellerName: user.name || '',
      sellerRole: user.role,
      sellerVerified: Boolean(user.verified),
      status: duplicateFlagged
        ? 'flagged'
        : user.role === 'admin'
          ? 'approved'
          : 'pending_review',
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('listings').insertOne(doc);
    doc._id = ins.insertedId;

    if (duplicateFlagged) {
      await db.collection('aiFlags').insertOne({
        documentId: ins.insertedId.toHexString(),
        ownerId: user.id,
        targetType: 'listing_duplicate_chassis',
        extracted: { chassisNo, title },
        flags: [
          {
            code: 'DUPLICATE_CHASSIS',
            severity: 'high',
            label: 'For human review',
            message: `Chassis number ${chassisNo} matches an existing active listing.`,
          },
        ],
        reviewStatus: 'pending',
        createdAt: now,
        updatedAt: now,
      });
    }

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'listing.create',
      targetId: ins.insertedId.toHexString(),
      targetType: 'listing',
      details: { duplicateFlagged },
    });

    return jsonResponse({ item: doc, duplicateFlagged }, 201);
  });
