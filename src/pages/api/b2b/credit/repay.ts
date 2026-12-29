// src/pages/api/b2b/credit/repay.ts — POST initiate PayStation repayment for a B2B credit PO
import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../../lib/api-response';
import { assertGarageAccess, requireRoles, writeAuditLog } from '../../../../lib/auth';
import { formatUtcYyyyMmDd, randomHex } from '../../../../lib/domain/workshop-helpers';
import { initiatePaystationPayment } from '../../../../lib/integrations/paystation';
import { getDb } from '../../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../../lib/serializers';

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['garage', 'admin']);
    const body = await readJsonBody(request);

    const poOid = toObjectId(body.poId);
    if (!poOid) {
      throw new AppError(400, 'Valid poId is required');
    }
    const po = await db.collection('partsPurchaseOrders').findOne({ _id: poOid });
    if (!po) {
      throw new AppError(404, 'Purchase order not found');
    }
    if (!(await assertGarageAccess(db, user, po.garageId))) {
      throw new AppError(403, 'Forbidden');
    }
    if (po.paymentStatus === 'paid') {
      throw new AppError(400, 'This purchase order is already paid');
    }

    const now = utcNow();
    const invNo = `MS-B2B-${formatUtcYyyyMmDd(now)}-${randomHex(3)}`;
    const amount = Math.round(Number(po.totalAmount || 0));

    const initRes = await initiatePaystationPayment({
      invoiceNumber: invNo,
      amount,
      custName: user.name || 'Garage Manager',
      custPhone: user.phone || '01700000000',
      custEmail: user.email || 'garage@motosheba.com',
      reference: po.poNumber || invNo,
      checkoutItems: `B2B Credit Repayment (${po.poNumber})`,
    });

    if (!initRes.ok) {
      throw new AppError(502, initRes.error || 'Payment initiation failed');
    }

    const payDoc: Record<string, any> = {
      invoiceNumber: invNo,
      userId: user.id,
      userName: user.name || '',
      userEmail: user.email || '',
      userPhone: user.phone || '',
      purpose: 'b2b_credit_repayment',
      targetId: poOid.toHexString(),
      title: `B2B Trade Credit Repayment — ${po.poNumber}`,
      amount,
      currency: 'BDT',
      gateway: 'paystation',
      environment: initRes.environment || 'sandbox',
      mode: initRes.mode || 'local_sandbox_simulator',
      paymentUrl: initRes.paymentUrl,
      status: 'initiated',
      trxId: null,
      paymentMethod: null,
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('payments').insertOne(payDoc);
    payDoc._id = ins.insertedId;

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'b2b.credit_repay_init',
      targetId: poOid.toHexString(),
      targetType: 'partsPurchaseOrder',
    });

    return jsonResponse(
      {
        payment: payDoc,
        paymentUrl: initRes.paymentUrl,
        mode: initRes.mode,
      },
      201
    );
  });
