import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../../lib/api-response';
import { requireRoles, writeAuditLog } from '../../../../lib/auth';
import { getDb } from '../../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../../lib/serializers';
import { sanitize } from '../../../../lib/validation';

export const PATCH: APIRoute = async ({ params, request }) =>
  handleApi(async () => {
    const db = await getDb();
    const adminUser = await requireRoles(request, db, ['admin']);
    const body = await readJsonBody(request);
    const lid = toObjectId(params.id);
    const newStatus = sanitize(body.status, 30);

    if (!lid || !['approved', 'rejected', 'flagged', 'pending_review'].includes(newStatus)) {
      throw new AppError(400, 'Valid listing id and status are required');
    }

    const res = await db.collection('listings').updateOne(
      { _id: lid },
      {
        $set: {
          status: newStatus,
          moderationNote: sanitize(body.note, 400),
          updatedAt: utcNow(),
        },
      }
    );
    if (res.matchedCount === 0) throw new AppError(404, 'Listing not found');

    await writeAuditLog(db, {
      actorId: adminUser.id,
      actorRole: adminUser.role,
      action: 'admin.listing_moderate',
      targetId: lid.toHexString(),
      targetType: 'listing',
      details: { status: newStatus },
    });
    return jsonResponse({ ok: true, status: newStatus });
  });
