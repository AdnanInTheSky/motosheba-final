// src/pages/api/b2b/catalog.ts — GET list, POST create & PATCH update B2B wholesale parts catalog
import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireRoles, writeAuditLog } from '../../../lib/auth';
import { escapeRegex } from '../../../lib/domain/workshop-helpers';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { clampNumber, sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ request, url }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['garage', 'mechanic', 'admin']);

    const includeInactive = url.searchParams.get('includeInactive');
    const category = url.searchParams.get('category');
    const model = url.searchParams.get('model');
    const q = url.searchParams.get('q');

    const filt: Record<string, any> = {};
    let projection: Record<string, number> | undefined;

    if (user.role !== 'admin') {
      filt.active = { $ne: false };
      projection = { costPriceBdt: 0 };
    } else if (includeInactive !== 'true') {
      filt.active = { $ne: false };
    }

    if (category) {
      filt.category = sanitize(category, 40);
    }
    if (model) {
      filt.compatibleModels = { $regex: escapeRegex(sanitize(model, 80)), $options: 'i' };
    }
    if (q) {
      const rx = { $regex: escapeRegex(sanitize(q, 80)), $options: 'i' };
      filt.$or = [{ name: rx }, { sku: rx }, { brand: rx }, { oemPartNo: rx }];
    }

    const items = await db
      .collection('wholesaleParts')
      .find(filt, projection ? { projection } : undefined)
      .sort({ category: 1, name: 1 })
      .limit(100)
      .toArray();

    return jsonResponse({ items });
  });

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['admin']);
    const body = await readJsonBody(request);

    const sku = sanitize(body.sku, 60).toUpperCase();
    const name = sanitize(body.name, 160);
    if (!sku || !name) {
      throw new AppError(400, 'sku and name are required');
    }

    const existing = await db.collection('wholesaleParts').findOne({ sku });
    if (existing) {
      throw new AppError(409, 'A wholesale part with this SKU already exists');
    }

    const now = utcNow();
    const doc: Record<string, any> = {
      sku,
      name,
      category: sanitize(body.category, 40) || 'filters',
      brand: sanitize(body.brand, 60),
      oemPartNo: sanitize(body.oemPartNo, 60),
      compatibleModels: body.compatibleModels || [],
      costPriceBdt: Math.round(clampNumber(body.costPriceBdt, 0, 10_000_000, 0)),
      wholesalePriceBdt: Math.round(clampNumber(body.wholesalePriceBdt, 1, 10_000_000, 500)),
      stockQty: Math.trunc(clampNumber(body.stockQty, 0, 100_000, 10)),
      supplierName: sanitize(body.supplierName, 120) || 'MotoSheba Wholesale',
      active: body.active !== false,
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('wholesaleParts').insertOne(doc);
    doc._id = ins.insertedId;

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'b2b.catalog_create',
      targetId: sku,
      targetType: 'wholesalePart',
    });

    return jsonResponse({ item: doc }, 201);
  });

export const PATCH: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    await requireRoles(request, db, ['admin']);
    const body = await readJsonBody(request);

    const pid = toObjectId(body.id);
    if (!pid) {
      throw new AppError(400, 'Valid id is required');
    }

    const updates: Record<string, any> = { updatedAt: utcNow() };
    const strFields: Array<[string, number]> = [
      ['name', 160],
      ['category', 40],
      ['brand', 60],
    ];
    for (const [fld, maxLen] of strFields) {
      if (fld in body) {
        updates[fld] = sanitize(body[fld], maxLen);
      }
    }
    if ('costPriceBdt' in body) {
      updates.costPriceBdt = Math.round(clampNumber(body.costPriceBdt, 0, 10_000_000, 0));
    }
    if ('wholesalePriceBdt' in body) {
      updates.wholesalePriceBdt = Math.round(clampNumber(body.wholesalePriceBdt, 1, 10_000_000, 1));
    }
    if ('stockQty' in body) {
      updates.stockQty = Math.trunc(clampNumber(body.stockQty, 0, 100_000, 0));
    }
    if ('active' in body) {
      updates.active = Boolean(body.active);
    }

    await db.collection('wholesaleParts').updateOne({ _id: pid }, { $set: updates });
    const item = await db.collection('wholesaleParts').findOne({ _id: pid });
    if (!item) {
      throw new AppError(404, 'Part not found');
    }

    return jsonResponse({ item });
  });
