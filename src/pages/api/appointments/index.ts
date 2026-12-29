import crypto from 'node:crypto';
import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { getAccessibleGarageIds, requireAuth, writeAuditLog } from '../../../lib/auth';
import {
  createRepairOrderForAppointment,
  ensureGarageResources,
} from '../../../lib/domain/appointments';
import { dispatchNotification } from '../../../lib/domain/notifications';
import {
  createCalendarEvent,
  getGoogleCalendarConfig,
} from '../../../lib/integrations/google-calendar';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { clampNumber, sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const url = new URL(request.url);

    const pageParam = url.searchParams.get('page');
    const limitParam = url.searchParams.get('limit');
    const garageId = url.searchParams.get('garageId');
    const date = url.searchParams.get('date');
    const status = url.searchParams.get('status');

    const filt: Record<string, any> = {};
    if (user.role === 'admin') {
      if (garageId) {
        filt.garageId = sanitize(garageId, 60);
      }
    } else if (['garage', 'mechanic'].includes(user.role)) {
      const gids = await getAccessibleGarageIds(db, user);
      if (garageId) {
        if (!gids.includes(garageId)) {
          throw new AppError(403, 'Forbidden for this garage');
        }
        filt.garageId = garageId;
      } else {
        filt.garageId = { $in: gids };
      }
    } else {
      filt.customerId = user.id;
    }

    if (date) filt.date = sanitize(date, 20);
    if (status) filt.status = sanitize(status, 30);

    const pageNum = Math.trunc(clampNumber(pageParam, 1, 500, 1));
    const limitNum = Math.trunc(clampNumber(limitParam, 1, 100, 20));
    const total = await db.collection('appointments').countDocuments(filt);

    const items = await db
      .collection('appointments')
      .find(filt)
      .sort({ date: -1, startTime: -1, createdAt: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum)
      .toArray();

    return jsonResponse({
      items,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        pages: Math.max(1, Math.ceil(total / limitNum)),
      },
      calendarConfig: getGoogleCalendarConfig(),
    });
  });

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);

    const gid = toObjectId(body.garageId);
    const dateStr = sanitize(body.date, 20);
    const startTime = sanitize(body.startTime, 10);
    let endTime = sanitize(body.endTime, 10);
    if (!gid || !dateStr || !startTime) {
      throw new AppError(400, 'garageId, date, and startTime are required');
    }

    const garage = await db.collection('garages').findOne({ _id: gid });
    if (!garage) {
      throw new AppError(404, 'Garage not found');
    }

    const gidStr = gid.toHexString();
    const [bays, mechanics] = await ensureGarageResources(db, gidStr);
    const bayId = sanitize(body.bayId, 60) || (bays.length > 0 ? String(bays[0]._id) : '');
    const mechId =
      sanitize(body.mechanicId, 60) || (mechanics.length > 0 ? String(mechanics[0]._id) : '');

    // Double-booking prevention on bay and mechanic
    const conflictOr: Array<Record<string, any>> = [];
    if (bayId) conflictOr.push({ bayId });
    if (mechId) conflictOr.push({ mechanicId: mechId });

    if (conflictOr.length > 0) {
      const conflict = await db.collection('appointments').findOne({
        garageId: gidStr,
        date: dateStr,
        startTime,
        status: { $in: ['pending', 'confirmed'] },
        $or: conflictOr,
      });
      if (conflict) {
        throw new AppError(409, 'Selected bay or mechanic is already booked for this time slot');
      }
    }

    const bayObj = bays.find((b) => String(b._id) === bayId) ?? bays[0] ?? {};
    const mechObj = mechanics.find((m) => String(m._id) === mechId) ?? mechanics[0] ?? {};

    if (!endTime) {
      const parsedHour = startTime.includes(':') ? parseInt(startTime.split(':')[0], 10) : 10;
      const hour = Number.isFinite(parsedHour) ? parsedHour : 10;
      endTime = `${String(Math.min(23, hour + 1)).padStart(2, '0')}:00`;
    }

    const confirmImmediately = body.confirmImmediately !== false;
    const status = confirmImmediately ? 'confirmed' : 'pending';
    const now = utcNow();
    const ymd = now.toISOString().slice(0, 10).replace(/-/g, '');
    const refCode = `APT-${ymd}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const price = Math.round(clampNumber(body.price, 0, 5_000_000, 2500));
    const deposit = Math.round(
      clampNumber(body.depositAmount, 0, price || 500_000, Math.min(500, price))
    );

    const doc: Record<string, any> = {
      referenceCode: refCode,
      garageId: gidStr,
      garageName: garage.name || '',
      customerId: user.id,
      customerName: user.name || '',
      customerPhone: sanitize(body.phone, 30) || user.phone || '',
      customerEmail: user.email || '',
      vehicleId: sanitize(body.vehicleId, 60) || null,
      vehicleInfo: sanitize(body.vehicleInfo, 160) || 'Registered Vehicle',
      serviceName: sanitize(body.serviceName, 120) || 'General Service',
      date: dateStr,
      startTime,
      endTime,
      bayId: String(bayObj._id ?? bayId),
      bayName: bayObj.name || 'Bay 1',
      mechanicId: String(mechObj._id ?? mechId),
      mechanicName: mechObj.name || 'Assigned Mechanic',
      price,
      depositAmount: deposit,
      depositPaid: false,
      notes: sanitize(body.notes, 500),
      status,
      calendarSyncStatus: 'pending',
      calendarEventId: null,
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('appointments').insertOne(doc);
    doc._id = ins.insertedId;
    const apptIdStr = ins.insertedId.toHexString();

    const calRes = await createCalendarEvent(doc, garage);
    await db.collection('calendarEvents').updateOne(
      { appointmentId: apptIdStr },
      {
        $set: {
          appointmentId: apptIdStr,
          garageId: gidStr,
          externalEventId: calRes.externalEventId ?? null,
          calendarId: calRes.calendarId ?? null,
          mode: calRes.mode ?? null,
          syncStatus: calRes.syncStatus ?? null,
          htmlLink: calRes.htmlLink ?? null,
          lastError: calRes.error ?? null,
          updatedAt: now,
        },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true }
    );

    const syncStatus = calRes.syncStatus || 'failed';
    await db.collection('appointments').updateOne(
      { _id: ins.insertedId },
      {
        $set: {
          calendarSyncStatus: syncStatus,
          calendarEventId: calRes.externalEventId ?? null,
          calendarMode: calRes.mode ?? null,
        },
      }
    );
    doc.calendarSyncStatus = syncStatus;
    doc.calendarEventId = calRes.externalEventId ?? null;
    doc.calendarMode = calRes.mode ?? null;

    let repairOrder: Record<string, any> | null = null;
    if (status === 'confirmed') {
      repairOrder = await createRepairOrderForAppointment(db, doc);
    }

    await dispatchNotification(db, {
      eventKey: 'appointment.confirmed',
      eventId: apptIdStr,
      userId: user.id,
      phone: doc.customerPhone,
      email: doc.customerEmail,
      data: doc,
    });

    if (garage.ownerId) {
      await dispatchNotification(db, {
        eventKey: 'appointment.incoming_garage',
        eventId: `${apptIdStr}:garage`,
        userId: String(garage.ownerId),
        phone: garage.phone,
        data: doc,
      });
    }

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'appointment.create',
      targetId: apptIdStr,
      targetType: 'appointment',
      details: { referenceCode: refCode, calendarSyncStatus: doc.calendarSyncStatus },
    });

    return jsonResponse({ item: doc, repairOrder }, 201);
  });
