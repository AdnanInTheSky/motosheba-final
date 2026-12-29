// src/pages/api/b2b/credit/index.ts — GET garage trade credit & POST recompute / set KYC
import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../../lib/api-response';
import {
  assertGarageAccess,
  getAccessibleGarageIds,
  requireRoles,
  writeAuditLog,
} from '../../../../lib/auth';
import { recomputeGarageCredit } from '../../../../lib/domain/b2b-credit';
import { getDb } from '../../../../lib/mongodb';
import { utcNow } from '../../../../lib/serializers';
import { clampNumber, sanitize } from '../../../../lib/validation';

export const GET: APIRoute = async ({ request, url }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['garage', 'mechanic', 'provider', 'admin']);

    const allItems = url.searchParams.get('all');
    if (allItems === 'true') {
      if (user.role !== 'admin' && user.role !== 'provider') {
        throw new AppError(403, 'Requires role: admin, provider');
      }
      const items = await db
        .collection('garageCreditAccounts')
        .find({})
        .sort({ creditScore: -1 })
        .limit(100)
        .toArray();
      return jsonResponse({ items });
    }

    let gidStr = sanitize(url.searchParams.get('garageId'), 60);
    if (!gidStr) {
      const gids = await getAccessibleGarageIds(db, user);
      gidStr = gids[0] ?? '';
    }
    if (!gidStr) {
      throw new AppError(400, 'garageId is required');
    }
    if (
      (user.role === 'garage' || user.role === 'mechanic') &&
      !(await assertGarageAccess(db, user, gidStr))
    ) {
      throw new AppError(403, 'Forbidden');
    }

    const res = await recomputeGarageCredit(db, gidStr);
    const ledger = await db
      .collection('creditLedgerEntries')
      .find({ garageId: gidStr })
      .sort({ createdAt: -1 })
      .limit(30)
      .toArray();

    return jsonResponse({ ...res, ledger });
  });

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['garage', 'admin']);
    const body = await readJsonBody(request);

    let gidStr = sanitize(body.garageId, 60);
    if (!gidStr) {
      const gids = await getAccessibleGarageIds(db, user);
      gidStr = gids[0] ?? '';
    }
    if (!gidStr) {
      throw new AppError(400, 'garageId is required');
    }

    const action = sanitize(body.action, 30);
    if (action === 'set_kyc') {
      if (user.role !== 'admin') {
        throw new AppError(403, 'Admin only');
      }
      const now = utcNow();
      const updates: Record<string, any> = { updatedAt: now };
      if ('kycVerified' in body) {
        updates.kycVerified = Boolean(body.kycVerified);
      }
      if (['active', 'suspended', 'locked'].includes(body.status)) {
        updates.status = body.status;
      }
      if ('overrideLimitBdt' in body) {
        updates.overrideLimitBdt =
          body.overrideLimitBdt !== null && body.overrideLimitBdt !== undefined
            ? Math.round(clampNumber(body.overrideLimitBdt, 0, 5_000_000, 0))
            : null;
      }
      await db.collection('garageCreditAccounts').updateOne(
        { garageId: gidStr },
        { $set: updates, $setOnInsert: { garageId: gidStr, createdAt: now } },
        { upsert: true }
      );
    } else if (user.role !== 'admin' && !(await assertGarageAccess(db, user, gidStr))) {
      throw new AppError(403, 'Forbidden');
    }

    const res = await recomputeGarageCredit(db, gidStr);
    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'b2b.credit_recompute',
      targetId: gidStr,
      targetType: 'garageCreditAccount',
    });

    return jsonResponse({ ok: true, ...res });
  });
