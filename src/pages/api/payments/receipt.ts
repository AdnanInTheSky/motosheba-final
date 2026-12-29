import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse } from '../../../lib/api-response';
import { requireAuth } from '../../../lib/auth';
import { getDb } from '../../../lib/mongodb';
import { sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const url = new URL(request.url);
    const sp = url.searchParams;

    const invNo = sanitize(sp.get('invoice') || sp.get('invoiceNumber'), 80);
    if (!invNo) {
      throw new AppError(400, 'invoice parameter is required');
    }

    const payment = await db.collection('payments').findOne({ invoiceNumber: invNo });
    if (!payment) {
      throw new AppError(404, 'Payment not found');
    }
    if (payment.userId !== user.id && user.role !== 'admin') {
      throw new AppError(403, 'Forbidden');
    }

    return jsonResponse({
      receipt: {
        receiptNumber: `RCPT-${invNo}`,
        invoiceNumber: invNo,
        trxId: payment.trxId,
        gateway: payment.gateway || 'paystation',
        environment: payment.environment || 'sandbox',
        mode: payment.mode,
        status: payment.status,
        purpose: payment.purpose,
        title: payment.title,
        amount: payment.amount,
        currency: payment.currency || 'BDT',
        paymentMethod: payment.paymentMethod,
        payer: {
          name: payment.userName,
          email: payment.userEmail,
          phone: payment.userPhone,
        },
        refund: payment.refund,
        issuedAt: payment.updatedAt || payment.createdAt,
      },
    });
  });
