import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { writeAuditLog } from '../../../lib/auth';
import { propagatePaidStatus } from '../../../lib/domain/payments';
import { getPaystationConfig, verifyPaystationTransaction } from '../../../lib/integrations/paystation';
import { getDb } from '../../../lib/mongodb';
import { utcNow } from '../../../lib/serializers';
import { sanitize } from '../../../lib/validation';

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const url = new URL(request.url);
    const body = await readJsonBody(request);

    const invNo = sanitize(
      body.invoice_number ||
        body.invoiceNumber ||
        url.searchParams.get('invoice_number') ||
        url.searchParams.get('invoice'),
      80
    );
    if (!invNo) {
      throw new AppError(400, 'invoice_number is required');
    }

    const payment = await db.collection('payments').findOne({ invoiceNumber: invNo });
    if (!payment) {
      throw new AppError(404, 'Payment record not found');
    }

    const cfg = getPaystationConfig();
    if (!cfg.hasLiveCreds) {
      return jsonResponse({
        ok: true,
        verifiedRemotely: false,
        message:
          'Webhook received in local simulator mode; payload ignored without remote verification.',
        status: payment.status,
      });
    }

    const remote = await verifyPaystationTransaction(invNo);
    if (remote.verifiedRemotely && remote.ok) {
      const now = utcNow();
      await db.collection('payments').updateOne(
        { _id: payment._id },
        {
          $set: {
            status: remote.status || payment.status,
            trxId: remote.trxId || payment.trxId,
            paymentMethod: remote.paymentMethod || payment.paymentMethod,
            verifiedAt: now,
            updatedAt: now,
          },
        }
      );

      const updated = await db.collection('payments').findOne({ _id: payment._id });
      if (updated && updated.status === 'paid') {
        await propagatePaidStatus(db, updated);
      }

      await writeAuditLog(db, {
        actorRole: 'system',
        action: 'payment.webhook_verified',
        targetId: invNo,
        targetType: 'payment',
        details: { status: updated?.status },
      });

      return jsonResponse({
        ok: true,
        status: updated?.status,
        verifiedRemotely: true,
      });
    }

    return jsonResponse({
      ok: false,
      status: payment.status,
      verifiedRemotely: false,
    });
  });
