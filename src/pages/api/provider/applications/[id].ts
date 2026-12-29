import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../../lib/api-response';
import { requireRoles, writeAuditLog } from '../../../../lib/auth';
import { getDb } from '../../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../../lib/serializers';
import { sanitize } from '../../../../lib/validation';

const ALLOWED_PROVIDER_STATUSES = [
  'under_review',
  'docs_requested',
  'conditionally_approved',
  'declined',
  'active',
  'closed',
];

export const PATCH: APIRoute = async ({ params, request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['provider', 'admin']);
    const body = await readJsonBody(request);

    const aid = toObjectId(params.id);
    const newStatus = sanitize(body.status, 40);
    if (!aid || !ALLOWED_PROVIDER_STATUSES.includes(newStatus)) {
      throw new AppError(400, 'Valid id and status are required');
    }

    const now = utcNow();
    const note = sanitize(body.note, 400) || `Provider updated status to ${newStatus}`;

    const res = await db.collection('applications').updateOne(
      { _id: aid },
      {
        $set: { status: newStatus, updatedAt: now },
        $push: { statusHistory: { status: newStatus, note, by: user.id, at: now } } as any,
      }
    );

    if (res.matchedCount === 0) {
      throw new AppError(404, 'Application not found');
    }

    const updated = await db.collection('applications').findOne({ _id: aid });
    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'provider.application_update',
      targetId: aid.toHexString(),
      targetType: 'application',
      details: { status: newStatus },
    });

    return jsonResponse({ item: updated, isSimulated: true });
  });
