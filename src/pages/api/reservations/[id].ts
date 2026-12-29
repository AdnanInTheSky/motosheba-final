import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireRoles, writeAuditLog } from '../../../lib/auth';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { sanitize } from '../../../lib/validation';

const VALID_STATUSES = new Set([
  'requested',
  'confirmed',
  'inspection_scheduled',
  'completed',
  'cancelled',
]);

export const PATCH: APIRoute = async ({ params, request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['buyer', 'seller', 'dealer', 'admin']);
    const rid = toObjectId(params.id);
    if (!rid) {
      throw new AppError(400, 'Invalid reservation ID');
    }

    const resDoc = await db.collection('reservations').findOne({ _id: rid });
    if (!resDoc) {
      throw new AppError(404, 'Reservation not found');
    }
    if (user.role !== 'admin' && user.id !== resDoc.buyerId && user.id !== resDoc.sellerId) {
      throw new AppError(403, 'Forbidden');
    }

    const body = await readJsonBody(request);
    const newStatus = sanitize(body.status, 40);
    if (!VALID_STATUSES.has(newStatus)) {
      throw new AppError(400, 'Invalid reservation status');
    }

    const now = utcNow();
    const note = sanitize(body.note, 300) || `Status updated to ${newStatus}`;

    await db.collection('reservations').updateOne(
      { _id: rid },
      {
        $set: { status: newStatus, updatedAt: now },
        $push: {
          timeline: { status: newStatus, note, at: now, by: user.id } as any,
        },
      }
    );

    const updated = await db.collection('reservations').findOne({ _id: rid });
    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'reservation.update',
      targetId: rid.toHexString(),
      targetType: 'reservation',
      details: { status: newStatus },
    });

    return jsonResponse({ item: updated });
  });
