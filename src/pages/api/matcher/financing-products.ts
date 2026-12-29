import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { getOptionalUser, requireRoles, writeAuditLog } from '../../../lib/auth';
import { ensureMatcherSeeds, randomHexUpper } from '../../../lib/domain/finance-helpers';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { clampNumber, sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ request, url }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await getOptionalUser(request, db);
    await ensureMatcherSeeds(db);

    const includeInactive = url.searchParams.get('includeInactive');
    const filt: Record<string, any> = {};
    if (!(includeInactive === 'true' && user && (user.role === 'admin' || user.role === 'provider'))) {
      filt.active = { $ne: false };
    }

    const items = await db
      .collection('financingProducts')
      .find(filt)
      .sort({ interestRatePct: 1, createdAt: -1 })
      .limit(100)
      .toArray();

    return jsonResponse({ items });
  });

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['provider', 'admin']);
    const body = await readJsonBody(request);

    const inst = sanitize(body.institutionName, 120);
    const pname = sanitize(body.productName, 120);
    if (!inst || !pname) {
      throw new AppError(400, 'institutionName and productName are required');
    }

    const now = utcNow();
    const doc: Record<string, any> = {
      code: sanitize(body.code, 50).toUpperCase() || `FIN-${randomHexUpper(3)}`,
      institutionName: inst,
      productName: pname,
      minAmount: Math.round(clampNumber(body.minAmount ?? 200_000, 10_000, 100_000_000, 200_000)),
      maxAmount: Math.round(clampNumber(body.maxAmount ?? 10_000_000, 50_000, 500_000_000, 10_000_000)),
      minMonthlyIncome: Math.round(clampNumber(body.minMonthlyIncome ?? 40_000, 0, 50_000_000, 40_000)),
      minDownPaymentPct: clampNumber(body.minDownPaymentPct ?? 20, 0, 80, 20),
      interestRatePct: clampNumber(body.interestRatePct ?? 11.5, 1, 35, 11.5),
      processingFeePct: clampNumber(body.processingFeePct ?? 1.0, 0, 10, 1.0),
      minTenureMonths: Math.trunc(clampNumber(body.minTenureMonths ?? 12, 6, 120, 12)),
      maxTenureMonths: Math.trunc(clampNumber(body.maxTenureMonths ?? 72, 6, 120, 72)),
      maxDtiPct: clampNumber(body.maxDtiPct ?? 50, 10, 90, 50),
      maxVehicleAge: Math.trunc(clampNumber(body.maxVehicleAge ?? 10, 1, 30, 10)),
      minEmploymentYears: clampNumber(body.minEmploymentYears ?? 1, 0, 20, 1),
      allowedEmploymentTypes: body.allowedEmploymentTypes || [
        'salaried',
        'govt_service',
        'business_owner',
        'self_employed',
      ],
      allowedVehicleCategories: body.allowedVehicleCategories || [
        'sedan',
        'suv',
        'hatchback',
        'hybrid_ev',
      ],
      allowedConditions: body.allowedConditions || ['new', 'reconditioned', 'used'],
      allowedUsages: body.allowedUsages || ['personal'],
      active: body.active !== false,
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('financingProducts').insertOne(doc);
    doc._id = ins.insertedId;

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'matcher.financing_product_create',
      targetId: ins.insertedId.toHexString(),
      targetType: 'financingProduct',
    });

    return jsonResponse({ item: doc }, 201);
  });

export const PATCH: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    await requireRoles(request, db, ['provider', 'admin']);
    const body = await readJsonBody(request);

    const pid = toObjectId(body.id || body.productId);
    if (!pid) {
      throw new AppError(400, 'Valid id is required');
    }

    const updates: Record<string, any> = { updatedAt: utcNow() };
    if ('active' in body) {
      updates.active = Boolean(body.active);
    }
    for (const fld of ['interestRatePct', 'minMonthlyIncome', 'minDownPaymentPct', 'maxVehicleAge'] as const) {
      if (fld in body) {
        updates[fld] = Number(body[fld]);
      }
    }

    await db.collection('financingProducts').updateOne({ _id: pid }, { $set: updates });
    const item = await db.collection('financingProducts').findOne({ _id: pid });
    if (!item) {
      throw new AppError(404, 'Product not found');
    }

    return jsonResponse({ item });
  });
