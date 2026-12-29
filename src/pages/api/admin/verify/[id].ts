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
    const pid = toObjectId(params.id);
    const newStatus = sanitize(body.status, 30);

    if (!pid || !['verified', 'rejected', 'pending'].includes(newStatus)) {
      throw new AppError(400, 'Valid profile id and status are required');
    }

    const profile = await db.collection('profiles').findOne({ _id: pid });
    if (!profile) throw new AppError(404, 'Profile not found');

    const now = utcNow();
    await db.collection('profiles').updateOne(
      { _id: pid },
      {
        $set: {
          verificationStatus: newStatus,
          reviewNote: sanitize(body.note, 400),
          updatedAt: now,
        },
      }
    );

    const uOid = toObjectId(profile.userId);
    if (uOid) {
      await db.collection('users').updateOne(
        { _id: uOid },
        { $set: { verified: newStatus === 'verified', updatedAt: now } }
      );
    }

    await writeAuditLog(db, {
      actorId: adminUser.id,
      actorRole: adminUser.role,
      action: 'admin.profile_verify',
      targetId: pid.toHexString(),
      targetType: 'profile',
      details: { status: newStatus },
    });
    return jsonResponse({ ok: true, status: newStatus });
  });
