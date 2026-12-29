import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { getOptionalUser, requireRoles } from '../../../lib/auth';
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
      .collection('insurancePolicies')
      .find(filt)
      .sort({ createdAt: -1 })
      .limit(100)
      .toArray();

    return jsonResponse({ items });
  });

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    await requireRoles(request, db, ['provider', 'admin']);
    const body = await readJsonBody(request);

    const prov = sanitize(body.providerName, 120);
    const pname = sanitize(body.policyName, 120);
    if (!prov || !pname) {
      throw new AppError(400, 'providerName and policyName are required');
    }

    const now = utcNow();
    const doc: Record<string, any> = {
      code: sanitize(body.code, 50).toUpperCase() || `INS-${randomHexUpper(3)}`,
      providerName: prov,
      policyName: pname,
      coverageType: sanitize(body.coverageType, 30) || 'comprehensive',
      allowedVehicleCategories: body.allowedVehicleCategories || [
        'sedan',
        'suv',
        'hatchback',
        'hybrid_ev',
      ],
      allowedUsages: body.allowedUsages || ['personal'],
      maxVehicleAge: Math.trunc(clampNumber(body.maxVehicleAge ?? 15, 1, 30, 15)),
      deductibleAmount: Math.round(clampNumber(body.deductibleAmount ?? 5000, 0, 500_000, 5000)),
      premiumRules: body.premiumRules || { baseRatePct: 2.1, vatPct: 15, stampDuty: 500 },
      active: body.active !== false,
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('insurancePolicies').insertOne(doc);
    doc._id = ins.insertedId;

    return jsonResponse({ item: doc }, 201);
  });

export const PATCH: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    await requireRoles(request, db, ['provider', 'admin']);
    const body = await readJsonBody(request);

    const pid = toObjectId(body.id || body.policyId);
    if (!pid) {
      throw new AppError(400, 'Valid id is required');
    }

    const updates: Record<string, any> = { updatedAt: utcNow() };
    if ('active' in body) {
      updates.active = Boolean(body.active);
    }
    if ('deductibleAmount' in body) {
      updates.deductibleAmount = Math.round(Number(body.deductibleAmount));
    }
    if ('maxVehicleAge' in body) {
      updates.maxVehicleAge = Math.trunc(Number(body.maxVehicleAge));
    }

    await db.collection('insurancePolicies').updateOne({ _id: pid }, { $set: updates });
    const item = await db.collection('insurancePolicies').findOne({ _id: pid });
    if (!item) {
      throw new AppError(404, 'Policy not found');
    }

    return jsonResponse({ item });
  });
