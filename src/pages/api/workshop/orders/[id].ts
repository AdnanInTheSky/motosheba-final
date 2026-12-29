// src/pages/api/workshop/orders/[id].ts — GET single repair order & PATCH workshop actions
import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../../lib/api-response';
import {
  assertGarageAccess,
  requireAuth,
  requireRoles,
  writeAuditLog,
} from '../../../../lib/auth';
import { dispatchNotification } from '../../../../lib/domain/notifications';
import {
  REPAIR_ORDER_STAGES,
  sanitizeOrderForCustomer,
} from '../../../../lib/domain/workshop-helpers';
import { getDb } from '../../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../../lib/serializers';
import { clampNumber, sanitize } from '../../../../lib/validation';

export const GET: APIRoute = async ({ params, request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);

    const oid = toObjectId(params.id);
    if (!oid) {
      throw new AppError(400, 'Invalid repair order ID');
    }
    const order = await db.collection('repairOrders').findOne({ _id: oid });
    if (!order) {
      throw new AppError(404, 'Repair order not found');
    }

    const isWorkshop = await assertGarageAccess(db, user, order.garageId);
    if (!isWorkshop && order.customerId !== user.id) {
      throw new AppError(403, 'Forbidden');
    }

    const roStr = oid.toHexString();
    const [jobCard, laborRecords, partsUsage, invoice] = await Promise.all([
      db.collection('vehicleJobCards').findOne({ repairOrderId: roStr }),
      db.collection('laborRecords').find({ repairOrderId: roStr }).sort({ createdAt: -1 }).limit(100).toArray(),
      db.collection('partsUsage').find({ repairOrderId: roStr }).sort({ createdAt: -1 }).limit(100).toArray(),
      db.collection('invoices').findOne({ repairOrderId: roStr }),
    ]);

    return jsonResponse({
      order: isWorkshop ? order : sanitizeOrderForCustomer(order),
      jobCard,
      laborRecords,
      partsUsage,
      invoice,
      stages: REPAIR_ORDER_STAGES,
    });
  });

export const PATCH: APIRoute = async ({ params, request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['garage', 'mechanic', 'admin']);
    const body = await readJsonBody(request);

    const oid = toObjectId(params.id);
    if (!oid) {
      throw new AppError(400, 'Invalid repair order ID');
    }
    const order = await db.collection('repairOrders').findOne({ _id: oid });
    if (!order) {
      throw new AppError(404, 'Repair order not found');
    }
    if (!(await assertGarageAccess(db, user, order.garageId))) {
      throw new AppError(403, 'Forbidden');
    }

    const action = sanitize(body.action, 40);
    const now = utcNow();
    const roStr = oid.toHexString();

    if (action === 'assign') {
      if (user.role !== 'garage' && user.role !== 'admin') {
        throw new AppError(403, 'Only garage manager or admin can assign mechanics');
      }
      await db.collection('repairOrders').updateOne(
        { _id: oid },
        {
          $set: {
            assignedMechanicId: sanitize(body.assignedMechanicId || body.mechanicId, 60) || null,
            assignedMechanicName: sanitize(body.assignedMechanicName || body.mechanicName, 120),
            bayId: sanitize(body.bayId, 60) || order.bayId,
            bayName: sanitize(body.bayName, 80) || order.bayName,
            updatedAt: now,
          },
        }
      );
    } else if (action === 'update_status') {
      const newStatus = sanitize(body.status, 40);
      if (!(REPAIR_ORDER_STAGES as readonly string[]).includes(newStatus)) {
        throw new AppError(400, `Invalid status. Allowed: ${REPAIR_ORDER_STAGES.join(', ')}`);
      }
      const note = sanitize(body.note, 300) || `Stage updated to ${newStatus}`;
      await db.collection('repairOrders').updateOne(
        { _id: oid },
        {
          $set: { status: newStatus, updatedAt: now },
          $push: {
            statusHistory: { status: newStatus, note, by: user.id, at: now },
          } as any,
        }
      );
      await dispatchNotification(db, {
        eventKey: 'repair_order.status_changed',
        eventId: `${roStr}:${newStatus}:${Math.floor(now.getTime() / 1000)}`,
        userId: order.customerId,
        phone: order.customerPhone,
        email: order.customerEmail,
        data: {
          orderNumber: order.orderNumber,
          vehicleInfo: order.vehicleInfo,
          garageName: order.garageName,
          customerName: order.customerName,
          status: newStatus,
          note,
        },
      });
    } else if (action === 'update_job_card') {
      const jcUpdates: Record<string, any> = { updatedAt: now };
      if ('diagnosticNotes' in body) {
        jcUpdates.diagnosticNotes = sanitize(body.diagnosticNotes, 1500);
      }
      if ('odometerIn' in body) {
        jcUpdates.odometerIn = Math.trunc(clampNumber(body.odometerIn, 0, 2_000_000, 0));
      }
      if ('fuelLevel' in body) {
        jcUpdates.fuelLevel = sanitize(body.fuelLevel, 30);
      }
      if (Array.isArray(body.intakeChecklist)) {
        jcUpdates.intakeChecklist = body.intakeChecklist.slice(0, 30);
      }
      await db.collection('vehicleJobCards').updateOne(
        { repairOrderId: roStr },
        {
          $set: jcUpdates,
          $setOnInsert: { repairOrderId: roStr, garageId: order.garageId, createdAt: now },
        },
        { upsert: true }
      );
    } else if (action === 'add_labor') {
      const desc = sanitize(body.description || body.task, 200);
      const hours = Math.round(clampNumber(body.hours, 0.1, 200, 1.0) * 100) / 100;
      const rate = Math.round(clampNumber(body.hourlyRate, 0, 50_000, 1200));
      if (!desc) {
        throw new AppError(400, 'Labor description is required');
      }
      await db.collection('laborRecords').insertOne({
        repairOrderId: roStr,
        garageId: order.garageId,
        mechanicId: user.id,
        mechanicName: sanitize(body.mechanicName, 120) || user.name || '',
        description: desc,
        hours,
        hourlyRate: rate,
        totalCost: Math.round(hours * rate),
        createdAt: now,
      });
    } else if (action === 'add_part') {
      const partName = sanitize(body.partName || body.name, 160);
      const qty = Math.trunc(clampNumber(body.qty ?? body.quantity, 1, 500, 1));
      const unitCost = Math.round(clampNumber(body.unitCost ?? body.unitPrice, 0, 5_000_000, 0));
      if (!partName) {
        throw new AppError(400, 'Part name is required');
      }
      await db.collection('partsUsage').insertOne({
        repairOrderId: roStr,
        garageId: order.garageId,
        partName,
        sku: sanitize(body.sku, 60),
        qty,
        unitCost,
        totalCost: Math.round(qty * unitCost),
        addedBy: user.id,
        createdAt: now,
      });
    } else if (action === 'add_internal_note') {
      const noteText = sanitize(body.note || body.text, 1000);
      if (!noteText) {
        throw new AppError(400, 'Note text is required');
      }
      await db.collection('repairOrders').updateOne(
        { _id: oid },
        {
          $set: { updatedAt: now },
          $push: {
            internalNotes: { text: noteText, by: user.id, byName: user.name || '', at: now },
          } as any,
        }
      );
    } else if (action === 'add_recommendation') {
      const recText = sanitize(body.recommendation || body.text, 600);
      if (!recText) {
        throw new AppError(400, 'Recommendation text is required');
      }
      await db.collection('repairOrders').updateOne(
        { _id: oid },
        {
          $set: { updatedAt: now },
          $push: {
            recommendations: {
              text: recText,
              priority: sanitize(body.priority, 20) || 'medium',
              estimatedCost: Math.round(clampNumber(body.estimatedCost, 0, 5_000_000, 0)),
              by: user.id,
              at: now,
            },
          } as any,
        }
      );
    } else if (action === 'manager_review') {
      if (user.role !== 'garage' && user.role !== 'admin') {
        throw new AppError(403, 'Only garage manager or admin can perform manager review');
      }
      await db.collection('repairOrders').updateOne(
        { _id: oid },
        {
          $set: {
            managerReviewed: true,
            managerReviewedBy: user.id,
            managerReviewNote: sanitize(body.note, 500),
            managerReviewedAt: now,
            updatedAt: now,
          },
        }
      );
    } else {
      throw new AppError(400, 'Unsupported workshop order action');
    }

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: `workshop.order_${action}`,
      targetId: roStr,
      targetType: 'repairOrder',
    });

    const [updatedOrder, jobCard, laborRecords, partsUsage] = await Promise.all([
      db.collection('repairOrders').findOne({ _id: oid }),
      db.collection('vehicleJobCards').findOne({ repairOrderId: roStr }),
      db.collection('laborRecords').find({ repairOrderId: roStr }).sort({ createdAt: -1 }).limit(100).toArray(),
      db.collection('partsUsage').find({ repairOrderId: roStr }).sort({ createdAt: -1 }).limit(100).toArray(),
    ]);

    return jsonResponse({
      order: updatedOrder,
      jobCard,
      laborRecords,
      partsUsage,
    });
  });
