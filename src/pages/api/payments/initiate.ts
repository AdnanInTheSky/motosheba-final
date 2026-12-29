import crypto from 'node:crypto';
import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireAuth, writeAuditLog } from '../../../lib/auth';
import { initiatePaystationPayment } from '../../../lib/integrations/paystation';
import { getDb } from '../../../lib/mongodb';
import { enforceRateLimit } from '../../../lib/rate-limit';
import { serializeDoc, utcNow } from '../../../lib/serializers';
import { clampNumber, sanitize } from '../../../lib/validation';

function titleCasePurpose(purpose: string): string {
  return purpose
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    enforceRateLimit(request, 'payments_initiate', 60_000, 20);

    const body = await readJsonBody(request);
    const purpose = sanitize(body.purpose, 50) || 'service_invoice';
    const amount = Math.round(clampNumber(body.amount, 10, 50_000_000, 0));
    const title = sanitize(body.title, 180) || `MotoSheba ${titleCasePurpose(purpose)}`;
    const targetId = sanitize(body.targetId, 80) || null;

    if (amount < 10) {
      throw new AppError(400, 'Payment amount must be at least BDT 10');
    }

    if (targetId) {
      const existingPaid = await db
        .collection('payments')
        .findOne({ targetId, purpose, status: 'paid' });
      if (existingPaid) {
        throw new AppError(409, 'This item has already been paid.', {
          existingPayment: serializeDoc(existingPaid),
        });
      }
    }

    const now = utcNow();
    const ymd = now.toISOString().slice(0, 10).replace(/-/g, '');
    const invNo = `MS-${ymd}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const phone = sanitize(body.phone, 30) || user.phone || '';
    const address = sanitize(body.address, 200) || 'Dhaka, Bangladesh';

    const initRes = await initiatePaystationPayment({
      invoiceNumber: invNo,
      amount,
      custName: user.name || 'MotoSheba Customer',
      custPhone: phone || '01700000000',
      custEmail: user.email || 'customer@motosheba.com',
      custAddress: address,
      reference: targetId || invNo,
      checkoutItems: title,
    });

    if (!initRes.ok) {
      throw new AppError(502, initRes.error || 'PayStation initiation failed');
    }

    const doc: Record<string, any> = {
      invoiceNumber: invNo,
      userId: user.id,
      userName: user.name || '',
      userEmail: user.email || '',
      userPhone: phone,
      purpose,
      targetId,
      title,
      amount,
      currency: 'BDT',
      gateway: 'paystation',
      environment: initRes.environment || 'sandbox',
      mode: initRes.mode || 'local_sandbox_simulator',
      paymentUrl: initRes.paymentUrl,
      status: 'initiated',
      trxId: null,
      paymentMethod: null,
      settledAt: null,
      refund: null,
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('payments').insertOne(doc);
    doc._id = ins.insertedId;

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'payment.initiate',
      targetId: invNo,
      targetType: 'payment',
      details: { amount, purpose, mode: doc.mode },
    });

    return jsonResponse(
      {
        payment: doc,
        paymentUrl: doc.paymentUrl,
        mode: doc.mode,
        message: initRes.message || 'Payment initiated',
      },
      201
    );
  });
