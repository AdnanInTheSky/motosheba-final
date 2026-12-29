import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../../lib/api-response';
import { requireAuth, requireRoles, writeAuditLog } from '../../../../lib/auth';
import { getDb } from '../../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../../lib/serializers';
import { sanitize } from '../../../../lib/validation';

export const GET: APIRoute = async ({ params, request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const id = params.id || '';

    if (id === 'all') {
      const filt = user.role === 'admin' ? {} : { ownerId: user.id };
      const items = await db.collection('aiFlags').find(filt).sort({ createdAt: -1 }).limit(100).toArray();
      return jsonResponse({ items });
    }

    const oid = toObjectId(id);
    if (!oid) throw new AppError(400, 'Invalid AI flag ID');
    const item = await db.collection('aiFlags').findOne({ _id: oid });
    if (!item) throw new AppError(404, 'AI flag record not found');
    if (user.role !== 'admin' && item.ownerId !== user.id) throw new AppError(403, 'Forbidden');
    return jsonResponse({ item });
  });

export const PATCH: APIRoute = async ({ params, request }) =>
  handleApi(async () => {
    const db = await getDb();
    const adminUser = await requireRoles(request, db, ['admin']);
    const body = await readJsonBody(request);
    const oid = toObjectId(params.id);
    const reviewStatus = sanitize(body.reviewStatus, 30);

    if (!oid || !['confirmed', 'dismissed', 'pending'].includes(reviewStatus)) {
      throw new AppError(400, 'Valid flag id and reviewStatus (confirmed|dismissed|pending) are required');
    }

    const now = utcNow();
    const res = await db.collection('aiFlags').updateOne(
      { _id: oid },
      {
        $set: {
          reviewStatus,
          reviewedBy: adminUser.id,
          reviewNote: sanitize(body.note, 400),
          reviewedAt: now,
          updatedAt: now,
        },
      }
    );
    if (res.matchedCount === 0) throw new AppError(404, 'AI flag not found');
    const item = await db.collection('aiFlags').findOne({ _id: oid });

    await writeAuditLog(db, {
      actorId: adminUser.id,
      actorRole: adminUser.role,
      action: 'ai.flag_review',
      targetId: oid.toHexString(),
      targetType: 'aiFlag',
      details: { reviewStatus },
    });
    return jsonResponse({ item });
  });
