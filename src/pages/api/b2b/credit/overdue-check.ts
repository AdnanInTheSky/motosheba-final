// src/pages/api/b2b/credit/overdue-check.ts — POST scan B2B credit POs for overdue & send reminders
import type { APIRoute } from 'astro';
import { handleApi, jsonResponse } from '../../../../lib/api-response';
import { requireRoles, writeAuditLog } from '../../../../lib/auth';
import { recomputeGarageCredit } from '../../../../lib/domain/b2b-credit';
import { dispatchNotification } from '../../../../lib/domain/notifications';
import { formatUtcDateDash } from '../../../../lib/domain/workshop-helpers';
import { getDb } from '../../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../../lib/serializers';

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['admin']);

    const now = utcNow();
    const pos = await db
      .collection('partsPurchaseOrders')
      .find({
        paymentMode: 'trade_credit',
        paymentStatus: { $in: ['unpaid', 'overdue'] },
        status: { $ne: 'cancelled' },
      })
      .limit(500)
      .toArray();

    let markedOverdue = 0;
    let remindersSent = 0;
    const affectedGarages = new Set<string>();

    for (const po of pos) {
      if (!po.creditDueDate) continue;
      const due = new Date(po.creditDueDate);
      if (Number.isNaN(due.getTime())) continue;

      const daysDiff = Math.floor((due.getTime() - now.getTime()) / 86_400_000);
      const gidOid = toObjectId(po.garageId);
      const garage = gidOid ? await db.collection('garages').findOne({ _id: gidOid }) : null;
      const ownerId = garage?.ownerId ? String(garage.ownerId) : null;

      let eventKey: string | null = null;
      if (due < now) {
        if (po.paymentStatus !== 'overdue') {
          await db
            .collection('partsPurchaseOrders')
            .updateOne({ _id: po._id }, { $set: { paymentStatus: 'overdue', updatedAt: now } });
          markedOverdue += 1;
        }
        affectedGarages.add(String(po.garageId));
        eventKey = 'b2b_credit.overdue';
      } else if (daysDiff === 0) {
        eventKey = 'b2b_credit.due_today';
      } else if (daysDiff >= 1 && daysDiff <= 3) {
        eventKey = 'b2b_credit.due_soon_3d';
      }

      if (eventKey && ownerId) {
        await dispatchNotification(db, {
          eventKey,
          eventId: `${po._id.toHexString()}:${eventKey}:${formatUtcDateDash(now)}`,
          userId: ownerId,
          phone: garage?.phone ?? null,
          data: {
            garageName: po.garageName || 'Garage',
            poNumber: po.poNumber,
            amount: po.totalAmount,
            dueDate: formatUtcDateDash(due),
          },
        });
        remindersSent += 1;
      }
    }

    for (const gid of affectedGarages) {
      await recomputeGarageCredit(db, gid);
    }

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'b2b.overdue_check',
      targetType: 'garageCreditAccount',
      details: {
        scanned: pos.length,
        markedOverdue,
        frozenGarages: affectedGarages.size,
      },
    });

    return jsonResponse({
      ok: true,
      scanned: pos.length,
      markedOverdue,
      frozenGarages: affectedGarages.size,
      remindersSent,
    });
  });
