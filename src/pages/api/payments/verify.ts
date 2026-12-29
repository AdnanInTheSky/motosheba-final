import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse } from '../../../lib/api-response';
import { propagatePaidStatus } from '../../../lib/domain/payments';
import { verifyPaystationTransaction } from '../../../lib/integrations/paystation';
import { getDb } from '../../../lib/mongodb';
import { utcNow } from '../../../lib/serializers';
import { sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const url = new URL(request.url);
    const sp = url.searchParams;

    const invNo = sanitize(sp.get('invoice') || sp.get('invoice_number'), 80);
    const trxIdParam = sp.get('trx_id');
    if (!invNo) {
      throw new AppError(400, 'invoice parameter is required');
    }

    let payment = await db.collection('payments').findOne({ invoiceNumber: invNo });
    if (!payment) {
      throw new AppError(404, 'Payment record not found');
    }

    const remote = await verifyPaystationTransaction(invNo);
    const verifiedRemotely = Boolean(remote.verifiedRemotely);

    if (verifiedRemotely && remote.ok) {
      const newStatus = remote.status || payment.status;
      const now = utcNow();
      const updates: Record<string, any> = {
        status: newStatus,
        verifiedAt: now,
        updatedAt: now,
      };
      if (remote.trxId) {
        updates.trxId = remote.trxId;
      } else if (trxIdParam && !payment.trxId) {
        updates.trxId = sanitize(trxIdParam, 80);
      }
      if (remote.paymentMethod) {
        updates.paymentMethod = remote.paymentMethod;
      }

      await db.collection('payments').updateOne({ _id: payment._id }, { $set: updates });
      payment = await db.collection('payments').findOne({ _id: payment._id });
    }

    if (payment && payment.status === 'paid') {
      await propagatePaidStatus(db, payment);
      payment = await db.collection('payments').findOne({ _id: payment._id });
    }

    return jsonResponse({ payment, verifiedRemotely });
  });
