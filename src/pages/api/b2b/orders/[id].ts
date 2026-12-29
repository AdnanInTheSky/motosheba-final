// src/pages/api/b2b/orders/[id].ts — PATCH update B2B wholesale purchase order status
import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../../lib/api-response';
import { assertGarageAccess, requireRoles, writeAuditLog } from '../../../../lib/auth';
import { getDb } from '../../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../../lib/serializers';
import { sanitize } from '../../../../lib/validation';

export const PATCH: APIRoute = async ({ params, request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['garage', 'admin']);
    const body = await readJsonBody(request);

    const oid = toObjectId(params.id);
    if (!oid) {
      throw new AppError(400, 'Invalid PO ID');
    }
    const po = await db.collection('partsPurchaseOrders').findOne({ _id: oid });
    if (!po) {
      throw new AppError(404, 'Purchase order not found');
    }

    const newStatus = sanitize(body.status, 30);
    if (user.role !== 'admin') {
      if (!(await assertGarageAccess(db, user, po.garageId))) {
        throw new AppError(403, 'Forbidden');
      }
      if (newStatus !== 'cancelled' || po.status !== 'pending') {
        throw new AppError(403, 'Garages can only cancel pending purchase orders');
      }
    } else if (!['confirmed', 'dispatched', 'delivered', 'cancelled'].includes(newStatus)) {
      throw new AppError(400, 'Invalid status');
    }

    const now = utcNow();
    let syncedParts = 0;

    if (newStatus === 'cancelled' && po.status !== 'cancelled') {
      for (const item of po.items || []) {
        const pOid = toObjectId(item.partId);
        if (pOid) {
          await db
            .collection('wholesaleParts')
            .updateOne({ _id: pOid }, { $inc: { stockQty: Math.trunc(Number(item.qty ?? 1)) } });
        }
      }
      if (po.paymentMode === 'trade_credit' && po.paymentStatus !== 'paid') {
        const amt = Math.round(Number(po.totalAmount || 0));
        await db.collection('garageCreditAccounts').updateOne(
          { garageId: po.garageId },
          {
            $inc: { usedCreditBdt: -amt, availableCreditBdt: amt },
            $set: { updatedAt: now },
          }
        );
        await db.collection('creditLedgerEntries').insertOne({
          garageId: po.garageId,
          poId: oid.toHexString(),
          poNumber: po.poNumber,
          type: 'reversal',
          amountBdt: -amt,
          note: `Credit restored on PO ${po.poNumber} cancellation`,
          createdAt: now,
        });
      }
    }

    if (newStatus === 'delivered' && po.repairOrderId && !po.syncedToJobCard) {
      const roId = String(po.repairOrderId);
      for (const item of po.items || []) {
        await db.collection('partsUsage').insertOne({
          repairOrderId: roId,
          garageId: po.garageId,
          poId: oid.toHexString(),
          partName: item.name,
          sku: item.sku,
          qty: item.qty ?? 1,
          unitCost: item.unitPriceBdt ?? 0,
          totalCost: item.lineTotalBdt ?? 0,
          addedBy: user.id,
          createdAt: now,
        });
        syncedParts += 1;
      }
    }

    const updates: Record<string, any> = { status: newStatus, updatedAt: now };
    if (syncedParts > 0) {
      updates.syncedToJobCard = true;
    }
    if (body.note) {
      updates.statusNote = sanitize(body.note, 300);
    }

    await db.collection('partsPurchaseOrders').updateOne({ _id: oid }, { $set: updates });
    const updated = await db.collection('partsPurchaseOrders').findOne({ _id: oid });

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'b2b.order_update',
      targetId: oid.toHexString(),
      targetType: 'partsPurchaseOrder',
      details: { status: newStatus, syncedPartsCount: syncedParts },
    });

    return jsonResponse({ item: updated, syncedPartsCount: syncedParts });
  });
