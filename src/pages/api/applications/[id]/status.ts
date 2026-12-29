import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../../lib/api-response';
import { requireRoles, writeAuditLog } from '../../../../lib/auth';
import { getDb } from '../../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../../lib/serializers';
import { sanitize } from '../../../../lib/validation';

const ALLOWED_STATUSES = [
  'submitted',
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
    const user = await requireRoles(request, db, ['provider', 'admin', 'buyer', 'seller', 'garage']);
    const body = await readJsonBody(request);

    const aid = toObjectId(params.id);
    if (!aid) {
      throw new AppError(400, 'Invalid application ID');
    }

    const appDoc = await db.collection('applications').findOne({ _id: aid });
    if (!appDoc) {
      throw new AppError(404, 'Application not found');
    }
    if (user.role !== 'admin' && user.role !== 'provider' && appDoc.applicantId !== user.id) {
      throw new AppError(403, 'Forbidden');
    }

    const newStatus = sanitize(body.status, 40);
    if (!ALLOWED_STATUSES.includes(newStatus)) {
      throw new AppError(400, 'Invalid application status');
    }

    const now = utcNow();
    const note = sanitize(body.note, 400) || `Status updated to ${newStatus}`;

    await db.collection('applications').updateOne(
      { _id: aid },
      {
        $set: { status: newStatus, updatedAt: now },
        $push: { statusHistory: { status: newStatus, note, by: user.id, at: now } } as any,
      }
    );

    const updated = await db.collection('applications').findOne({ _id: aid });
    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'application.status_update',
      targetId: aid.toHexString(),
      targetType: 'application',
      details: { status: newStatus },
    });

    return jsonResponse({ item: updated });
  });
