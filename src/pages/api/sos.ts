import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../lib/api-response';
import { requireAuth, writeAuditLog } from '../../lib/auth';
import { sendSms } from '../../lib/integrations/bulksmsbd';
import { getDb } from '../../lib/mongodb';
import { toObjectId, utcNow } from '../../lib/serializers';
import { clampNumber, sanitize } from '../../lib/validation';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);

    const filt = ['garage', 'admin', 'mechanic'].includes(user.role)
      ? {}
      : { userId: user.id };

    const items = await db
      .collection('sosDispatches')
      .find(filt)
      .sort({ createdAt: -1 })
      .limit(50)
      .toArray();

    return jsonResponse({ items });
  });

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);

    const now = utcNow();
    const phone = sanitize(body.phone, 30) || user.phone || '';
    const issueType = sanitize(body.issueType, 80) || 'Breakdown';

    const doc: Record<string, any> = {
      userId: user.id,
      userName: user.name || '',
      phone,
      vehicleInfo: sanitize(body.vehicleInfo, 160),
      issueType,
      locationNote: sanitize(body.locationNote, 240),
      coords: {
        lat: Number(body.lat) || 23.8103,
        lng: Number(body.lng) || 90.4125,
      },
      techCoords: null,
      etaMinutes: 25,
      laborHours: 0,
      status: 'dispatched',
      timeline: [
        {
          status: 'dispatched',
          note: `SOS dispatched: ${issueType}`,
          at: now,
        },
      ],
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('sosDispatches').insertOne(doc);
    doc._id = ins.insertedId;

    const smsStatus = await sendSms(
      phone,
      `MotoSheba SOS received for ${issueType}. Nearest recovery technician has been notified (ETA ~25 min).`
    );

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'sos.dispatch',
      targetId: ins.insertedId.toHexString(),
      targetType: 'sosDispatch',
    });

    return jsonResponse({ item: doc, smsStatus }, 201);
  });

export const PATCH: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);

    const sid = toObjectId(body.id);
    if (!sid) {
      throw new AppError(400, 'Valid SOS id is required');
    }
    const doc = await db.collection('sosDispatches').findOne({ _id: sid });
    if (!doc) {
      throw new AppError(404, 'SOS dispatch not found');
    }
    if (
      !['garage', 'admin', 'mechanic'].includes(user.role) &&
      doc.userId !== user.id
    ) {
      throw new AppError(403, 'Forbidden');
    }

    const now = utcNow();
    const newStatus = sanitize(body.status, 30) || doc.status;
    const updates: Record<string, any> = {
      updatedAt: now,
      status: newStatus,
    };

    if ('etaMinutes' in body) {
      updates.etaMinutes = Math.trunc(clampNumber(body.etaMinutes, 0, 300, 20));
    }
    if ('laborHours' in body) {
      updates.laborHours = Math.round(clampNumber(body.laborHours, 0, 48, 0) * 100) / 100;
    }
    if (body.techLat != null && body.techLng != null) {
      updates.techCoords = { lat: Number(body.techLat), lng: Number(body.techLng) };
    }

    const note = sanitize(body.note, 300) || `Status updated to ${newStatus}`;
    await db.collection('sosDispatches').updateOne(
      { _id: sid },
      {
        $set: updates,
        $push: {
          timeline: {
            status: newStatus,
            note,
            at: now,
            by: user.id,
          },
        } as any,
      }
    );

    const updated = await db.collection('sosDispatches').findOne({ _id: sid });
    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'sos.update',
      targetId: sid.toHexString(),
      targetType: 'sosDispatch',
      details: { status: newStatus },
    });

    return jsonResponse({ item: updated });
  });
