import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { assertGarageAccess, requireAuth, writeAuditLog } from '../../../lib/auth';
import { createRepairOrderForAppointment } from '../../../lib/domain/appointments';
import { dispatchNotification } from '../../../lib/domain/notifications';
import {
  createCalendarEvent,
  deleteCalendarEvent,
  updateCalendarEvent,
} from '../../../lib/integrations/google-calendar';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ params, request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);

    const aid = toObjectId(params.id);
    if (!aid) {
      throw new AppError(400, 'Invalid appointment ID');
    }
    const item = await db.collection('appointments').findOne({ _id: aid });
    if (!item) {
      throw new AppError(404, 'Appointment not found');
    }
    if (
      item.customerId !== user.id &&
      !(await assertGarageAccess(db, user, item.garageId))
    ) {
      throw new AppError(403, 'Forbidden');
    }

    const cal = await db
      .collection('calendarEvents')
      .findOne({ appointmentId: aid.toHexString() });

    return jsonResponse({ item, calendarEvent: cal });
  });

export const PATCH: APIRoute = async ({ params, request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);

    const aid = toObjectId(params.id);
    if (!aid) {
      throw new AppError(400, 'Invalid appointment ID');
    }
    const appt = await db.collection('appointments').findOne({ _id: aid });
    if (!appt) {
      throw new AppError(404, 'Appointment not found');
    }
    if (
      appt.customerId !== user.id &&
      !(await assertGarageAccess(db, user, appt.garageId))
    ) {
      throw new AppError(403, 'Forbidden');
    }

    const aidStr = aid.toHexString();
    const action = sanitize(body.action, 30) || 'modify';
    const now = utcNow();
    const gidOid = toObjectId(appt.garageId);
    const garage = gidOid ? await db.collection('garages').findOne({ _id: gidOid }) : null;

    if (action === 'cancel') {
      const reason = sanitize(body.reason || body.note, 300) || 'Cancelled by user';
      const calRes = await deleteCalendarEvent(appt.calendarEventId);
      const syncStatus = calRes.syncStatus || 'cancelled_synced';

      await db.collection('appointments').updateOne(
        { _id: aid },
        {
          $set: {
            status: 'cancelled',
            cancelReason: reason,
            calendarSyncStatus: syncStatus,
            updatedAt: now,
          },
        }
      );
      await db.collection('calendarEvents').updateOne(
        { appointmentId: aidStr },
        { $set: { syncStatus, updatedAt: now } }
      );

      const updated = await db.collection('appointments').findOne({ _id: aid });
      await dispatchNotification(db, {
        eventKey: 'appointment.cancelled',
        eventId: `${aidStr}:cancel`,
        userId: appt.customerId,
        phone: appt.customerPhone,
        email: appt.customerEmail,
        data: { ...(updated || {}), note: reason },
      });

      await writeAuditLog(db, {
        actorId: user.id,
        actorRole: user.role,
        action: 'appointment.cancel',
        targetId: aidStr,
        targetType: 'appointment',
        details: { reason },
      });

      return jsonResponse({ item: updated });
    }

    if (action === 'resync') {
      const syncRes = appt.calendarEventId
        ? await updateCalendarEvent(appt.calendarEventId, appt, garage)
        : await createCalendarEvent(appt, garage);

      await db.collection('appointments').updateOne(
        { _id: aid },
        {
          $set: {
            calendarSyncStatus: syncRes.syncStatus || 'failed',
            calendarEventId: syncRes.externalEventId || appt.calendarEventId,
            updatedAt: now,
          },
        }
      );
      const updated = await db.collection('appointments').findOne({ _id: aid });
      return jsonResponse({ item: updated, syncResult: syncRes });
    }

    // Modify / reschedule / confirm
    const newDate = sanitize(body.date, 20) || appt.date;
    const newStart = sanitize(body.startTime, 10) || appt.startTime;
    const newEnd = sanitize(body.endTime, 10) || appt.endTime;
    const newBay = sanitize(body.bayId, 60) || appt.bayId;
    const newMech = sanitize(body.mechanicId, 60) || appt.mechanicId;
    const newStatus = sanitize(body.status, 30) || appt.status;

    const slotChanged =
      newDate !== appt.date ||
      newStart !== appt.startTime ||
      newBay !== appt.bayId ||
      newMech !== appt.mechanicId;

    if (slotChanged && newStatus !== 'cancelled') {
      const conflict = await db.collection('appointments').findOne({
        _id: { $ne: aid },
        garageId: appt.garageId,
        date: newDate,
        startTime: newStart,
        status: { $in: ['pending', 'confirmed'] },
        $or: [{ bayId: newBay }, { mechanicId: newMech }],
      });
      if (conflict) {
        throw new AppError(409, 'Target time slot conflicts with an existing appointment');
      }
    }

    const updates: Record<string, any> = {
      date: newDate,
      startTime: newStart,
      endTime: newEnd,
      bayId: newBay,
      mechanicId: newMech,
      status: newStatus,
      updatedAt: now,
    };
    if ('notes' in body) {
      updates.notes = sanitize(body.notes, 500);
    }

    await db.collection('appointments').updateOne({ _id: aid }, { $set: updates });
    const updated = await db.collection('appointments').findOne({ _id: aid });
    if (!updated) {
      throw new AppError(404, 'Appointment not found');
    }

    const calRes = await updateCalendarEvent(updated.calendarEventId, updated, garage);
    const syncStatus = calRes.syncStatus || 'failed';
    await db
      .collection('appointments')
      .updateOne({ _id: aid }, { $set: { calendarSyncStatus: syncStatus } });
    updated.calendarSyncStatus = syncStatus;

    if (newStatus === 'confirmed') {
      await createRepairOrderForAppointment(db, updated);
    }

    const note = sanitize(body.note, 300) || 'Appointment updated';
    await dispatchNotification(db, {
      eventKey: 'appointment.modified',
      eventId: `${aidStr}:mod:${Math.floor(now.getTime() / 1000)}`,
      userId: appt.customerId,
      phone: appt.customerPhone,
      email: appt.customerEmail,
      data: { ...updated, note },
    });

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'appointment.modify',
      targetId: aidStr,
      targetType: 'appointment',
    });

    return jsonResponse({ item: updated });
  });
