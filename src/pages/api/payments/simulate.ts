import crypto from 'node:crypto';
import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireAuth, writeAuditLog } from '../../../lib/auth';
import { getPaystationConfig } from '../../../lib/integrations/paystation';
import { getDb } from '../../../lib/mongodb';
import { utcNow } from '../../../lib/serializers';
import { sanitize } from '../../../lib/validation';

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const cfg = getPaystationConfig();

    if (cfg.hasLiveCreds) {
      throw new AppError(
        403,
        'Local payment simulator is disabled while live PayStation credentials are active'
      );
    }

    const body = await readJsonBody(request);
    const invNo = sanitize(body.invoiceNumber, 80);
    const outcome = sanitize(body.outcome, 20).toLowerCase() || 'paid';
    if (outcome !== 'paid' && outcome !== 'failed' && outcome !== 'cancelled') {
      throw new AppError(400, "outcome must be 'paid', 'failed', or 'cancelled'");
    }

    const payment = await db.collection('payments').findOne({ invoiceNumber: invNo });
    if (!payment) {
      throw new AppError(404, 'Payment invoice not found');
    }
    if (payment.userId !== user.id && user.role !== 'admin') {
      throw new AppError(403, 'Forbidden');
    }

    const now = utcNow();
    const trxId =
      outcome === 'paid' ? `PSTX-${crypto.randomBytes(4).toString('hex').toUpperCase()}` : null;
    const method = sanitize(body.paymentMethod, 40) || 'bKash (Sandbox)';

    await db.collection('payments').updateOne(
      { _id: payment._id },
      {
        $set: {
          status: outcome,
          trxId,
          paymentMethod: method,
          updatedAt: now,
        },
      }
    );

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'payment.simulate',
      targetId: invNo,
      targetType: 'payment',
      details: { outcome, trxId },
    });

    let redirectUrl = `/payment-callback?invoice=${encodeURIComponent(invNo)}&status=${outcome}`;
    if (trxId) {
      redirectUrl += `&trx_id=${encodeURIComponent(trxId)}`;
    }

    return jsonResponse({ ok: true, redirectUrl, trxId, status: outcome });
  });
