import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { getOptionalUser, writeAuditLog } from '../../../lib/auth';
import { ensureMatcherSeeds } from '../../../lib/domain/finance-helpers';
import {
  evaluateFinancingProduct,
  evaluateInsurancePolicy,
  normalizeFinancialProfile,
} from '../../../lib/domain/matcher-engine';
import { getDb } from '../../../lib/mongodb';
import { formatIso, toObjectId, utcNow } from '../../../lib/serializers';
import { sanitize } from '../../../lib/validation';

const RANK_ORDER: Record<string, number> = {
  Eligible: 0,
  'Potentially Eligible': 1,
  'Not Eligible': 2,
};

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await getOptionalUser(request, db);
    const body = await readJsonBody(request);

    await ensureMatcherSeeds(db);
    const mode = sanitize(body.mode, 20) || 'both';
    const vehicle: Record<string, any> = { ...(body.vehicle && typeof body.vehicle === 'object' ? body.vehicle : {}) };

    if (body.listingId) {
      const lid = toObjectId(body.listingId);
      if (lid) {
        const lst = await db.collection('listings').findOne({ _id: lid });
        if (lst) {
          if (vehicle.price === undefined) vehicle.price = lst.price ?? 2_000_000;
          if (vehicle.year === undefined) vehicle.year = lst.year ?? 2021;
          if (vehicle.category === undefined) vehicle.category = String(lst.bodyType ?? 'sedan').toLowerCase();
          if (vehicle.condition === undefined) vehicle.condition = String(lst.condition ?? 'reconditioned').toLowerCase();
          if (vehicle.label === undefined) vehicle.label = lst.title ?? '';
        }
      }
    } else if (body.vehicleId) {
      const vid = toObjectId(body.vehicleId);
      if (vid) {
        const veh = await db.collection('vehicles').findOne({ _id: vid });
        if (veh) {
          if (
            !veh.publicPassportEnabled &&
            (!user || (veh.ownerId !== user.id && user.role !== 'admin'))
          ) {
            throw new AppError(403, 'Forbidden for private vehicle');
          }
          if (vehicle.year === undefined) vehicle.year = veh.year ?? 2021;
          if (vehicle.label === undefined) {
            vehicle.label = `${veh.year ?? ''} ${veh.make ?? ''} ${veh.model ?? ''}`.trim();
          }
        }
      }
    }

    const savedProfile = user
      ? await db.collection('financialProfiles').findOne({ userId: user.id })
      : null;
    const rawProfile = {
      ...(savedProfile || {}),
      ...(body.profile && typeof body.profile === 'object' ? body.profile : {}),
    };
    const profile = normalizeFinancialProfile(rawProfile);

    let financingResults: ReturnType<typeof evaluateFinancingProduct>[] | null = null;
    let insuranceResults: ReturnType<typeof evaluateInsurancePolicy>[] | null = null;

    if (mode === 'financing' || mode === 'both') {
      const prods = await db
        .collection('financingProducts')
        .find({ active: { $ne: false } })
        .limit(50)
        .toArray();
      const scored = prods.map((p) => evaluateFinancingProduct(p, vehicle, profile));
      scored.sort((a, b) => {
        const ra = RANK_ORDER[a.status] ?? 3;
        const rb = RANK_ORDER[b.status] ?? 3;
        if (ra !== rb) return ra - rb;
        if (a.score !== b.score) return b.score - a.score;
        return Number(a.interestRatePct ?? 0) - Number(b.interestRatePct ?? 0);
      });
      financingResults = scored;
    }

    if (mode === 'insurance' || mode === 'both') {
      const pols = await db
        .collection('insurancePolicies')
        .find({ active: { $ne: false } })
        .limit(50)
        .toArray();
      const prefs = body.insurancePreferences && typeof body.insurancePreferences === 'object'
        ? body.insurancePreferences
        : {};
      const scoredIns = pols.map((p) => evaluateInsurancePolicy(p, vehicle, prefs));
      scoredIns.sort((a, b) => {
        const ra = RANK_ORDER[a.status] ?? 3;
        const rb = RANK_ORDER[b.status] ?? 3;
        if (ra !== rb) return ra - rb;
        if (a.score !== b.score) return b.score - a.score;
        return a.premium.estimatedAnnualPremium - b.premium.estimatedAnnualPremium;
      });
      insuranceResults = scoredIns;
    }

    const now = utcNow();
    let historyId: string | null = null;
    if (user && body.saveHistory !== false) {
      const hDoc = {
        userId: user.id,
        vehicleRefId: sanitize(body.listingId || body.vehicleId, 60) || null,
        mode,
        vehicle,
        profile,
        financing: financingResults,
        insurance: insuranceResults,
        createdAt: now,
      };
      const ins = await db.collection('matchingResults').insertOne(hDoc);
      historyId = ins.insertedId.toHexString();
      await writeAuditLog(db, {
        actorId: user.id,
        actorRole: user.role,
        action: 'matcher.evaluate',
        targetId: historyId,
        targetType: 'matchingResult',
      });
    }

    return jsonResponse({
      evaluatedAt: formatIso(now),
      historyId,
      vehicle,
      financing: financingResults,
      insurance: insuranceResults,
    });
  });
