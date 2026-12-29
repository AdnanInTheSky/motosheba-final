// src/lib/domain/payments.ts — Idempotent payment settlement propagation
import type { Db } from 'mongodb';
import { toObjectId, utcNow } from '../serializers';
import { recomputeGarageCredit } from './b2b-credit';
import { dispatchNotification } from './notifications';

export async function propagatePaidStatus(db: Db, payment: Record<string, any>): Promise<void> {
  if (payment.settledAt) return;
  const now = utcNow();

  // Atomic guard to prevent duplicate settlement on concurrent callbacks/webhooks
  const claimed = await db.collection('payments').findOneAndUpdate(
    { _id: payment._id, settledAt: null },
    { $set: { settledAt: now, updatedAt: now } }
  );
  if (!claimed) return;

  const purpose = String(payment.purpose || '');
  const targetId = payment.targetId;
  const targetOid = toObjectId(targetId);

  if (purpose === 'reservation_deposit' && targetOid) {
    await db.collection('reservations').updateOne(
      { _id: targetOid },
      {
        $set: { depositPaid: true, status: 'confirmed', updatedAt: now },
        $push: {
          timeline: {
            status: 'confirmed',
            note: `Deposit paid (${payment.invoiceNumber})`,
            at: now,
          } as any,
        },
      }
    );
  } else if (purpose === 'garage_booking' && targetOid) {
    await db
      .collection('bookings')
      .updateOne(
        { _id: targetOid },
        { $set: { paymentStatus: 'paid', paidAt: now, updatedAt: now } }
      );
  } else if (purpose === 'appointment_deposit' && targetOid) {
    await db.collection('appointments').updateOne(
      { _id: targetOid },
      {
        $set: {
          depositPaid: true,
          depositInvoice: payment.invoiceNumber,
          updatedAt: now,
        },
      }
    );
  } else if (purpose === 'service_invoice' && targetOid) {
    const inv = await db.collection('invoices').findOne({ _id: targetOid });
    await db.collection('invoices').updateOne(
      { _id: targetOid },
      {
        $set: {
          paymentStatus: 'paid',
          paidAt: now,
          paymentInvoice: payment.invoiceNumber,
          updatedAt: now,
        },
      }
    );
    if (inv?.repairOrderId) {
      const roOid = toObjectId(inv.repairOrderId);
      if (roOid) {
        await db
          .collection('repairOrders')
          .updateOne({ _id: roOid }, { $set: { paymentStatus: 'paid', updatedAt: now } });
      }
    }
    if (inv?.garageId) {
      await recomputeGarageCredit(db, String(inv.garageId));
    }
  } else if (purpose === 'b2b_credit_repayment' && targetOid) {
    const po = await db.collection('partsPurchaseOrders').findOne({ _id: targetOid });
    if (po && po.paymentStatus !== 'paid') {
      await db
        .collection('partsPurchaseOrders')
        .updateOne(
          { _id: targetOid },
          { $set: { paymentStatus: 'paid', paidAt: now, updatedAt: now } }
        );
      const amt = Math.round(Number(po.totalAmount || payment.amount || 0));
      await db.collection('garageCreditAccounts').updateOne(
        { garageId: po.garageId },
        {
          $inc: { usedCreditBdt: -amt, availableCreditBdt: amt },
          $set: { updatedAt: now },
        }
      );
      await db.collection('creditLedgerEntries').insertOne({
        garageId: po.garageId,
        poId: targetOid.toHexString(),
        poNumber: po.poNumber,
        type: 'repayment',
        amountBdt: -amt,
        note: `Repayment verified via PayStation (${payment.invoiceNumber})`,
        createdAt: now,
      });
      await recomputeGarageCredit(db, String(po.garageId));
    }
  } else if (purpose === 'spare_parts' && targetOid) {
    await db
      .collection('usedParts')
      .updateOne(
        { _id: targetOid },
        { $set: { status: 'sold', paymentStatus: 'paid', updatedAt: now } }
      );
  } else if ((purpose === 'insurance_premium' || purpose === 'finance_fee') && targetOid) {
    await db
      .collection('applications')
      .updateOne({ _id: targetOid }, { $set: { paymentStatus: 'paid', updatedAt: now } });
  }

  await dispatchNotification(db, {
    eventKey: 'payment.verified',
    eventId: String(payment.invoiceNumber),
    userId: payment.userId,
    phone: payment.userPhone,
    email: payment.userEmail,
    data: {
      customerName: payment.userName || 'Customer',
      invoiceNumber: payment.invoiceNumber,
      amount: payment.amount,
      title: payment.title || purpose,
      trxId: payment.trxId || 'VERIFIED',
      paymentMethod: payment.paymentMethod || 'PayStation',
    },
  });
}
