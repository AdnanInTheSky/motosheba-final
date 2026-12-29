import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { assertGarageAccess, requireRoles, writeAuditLog } from '../../../lib/auth';
import { refundPaystationTransaction } from '../../../lib/integrations/paystation';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { sanitize } from '../../../lib/validation';

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['admin', 'garage']);
    const body = await readJsonBody(request);

    const invNo = sanitize(body.invoiceNumber || body.invoice, 80);
    const reason = sanitize(body.reason, 300) || 'Authorized refund';
    if (!invNo) {
      throw new AppError(400, 'invoiceNumber is required');
    }

    const payment = await db.collection('payments').findOne({ invoiceNumber: invNo });
    if (!payment) {
      throw new AppError(404, 'Payment not found');
    }
    if (payment.status !== 'paid') {
      throw new AppError(400, 'Only paid transactions can be refunded');
    }

    if (user.role === 'garage') {
      const targetOid = toObjectId(payment.targetId);
      let authorized = false;
      if (targetOid) {
        for (const colName of ['invoices', 'appointments', 'bookings'] as const) {
          const rec = await db.collection(colName).findOne({ _id: targetOid });
          if (rec?.garageId && (await assertGarageAccess(db, user, rec.garageId))) {
            authorized = true;
            break;
          }
        }
      }
      if (!authorized) {
        throw new AppError(403, 'Forbidden: payment does not belong to your garage');
      }
    }

    const refRes = await refundPaystationTransaction({
      invoiceNumber: invNo,
      trxId: payment.trxId,
      refundAmount: Number(payment.amount || 0),
      reason,
    });
    if (!refRes.ok) {
      throw new AppError(502, refRes.error || refRes.message || 'Refund failed');
    }

    const now = utcNow();
    const refundInfo = {
      refundId: refRes.refundId,
      reason,
      amount: payment.amount,
      processedBy: user.id,
      processedAt: now,
    };

    await db.collection('payments').updateOne(
      { _id: payment._id },
      { $set: { status: 'refunded', refund: refundInfo, updatedAt: now } }
    );

    const updated = await db.collection('payments').findOne({ _id: payment._id });
    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'payment.refund',
      targetId: invNo,
      targetType: 'payment',
      details: { refundId: refundInfo.refundId, reason },
    });

    return jsonResponse({
      ok: true,
      payment: updated,
      message: refRes.message || 'Refunded',
    });
  });
