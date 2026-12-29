import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../lib/api-response';
import { requireRoles, writeAuditLog } from '../../lib/auth';
import { getDb } from '../../lib/mongodb';
import { toObjectId, utcNow } from '../../lib/serializers';
import { clampNumber, sanitize } from '../../lib/validation';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const url = new URL(request.url);
    const vehicleId = url.searchParams.get('vehicleId');
    const filt = vehicleId ? { vehicleId: sanitize(vehicleId, 60) } : {};

    const items = await db
      .collection('vehicleInspections')
      .find(filt)
      .sort({ inspectionDate: -1 })
      .limit(50)
      .toArray();

    return jsonResponse({ items });
  });

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['admin', 'garage']);
    const body = await readJsonBody(request);

    const vid = toObjectId(body.vehicleId);
    if (!vid) {
      throw new AppError(400, 'Valid vehicleId is required');
    }

    const vehicle = await db.collection('vehicles').findOne({ _id: vid });
    if (!vehicle) {
      throw new AppError(404, 'Vehicle not found');
    }

    const now = utcNow();
    const doc: Record<string, any> = {
      vehicleId: vid.toHexString(),
      vehicleLabel: `${vehicle.year ?? ''} ${vehicle.make ?? ''} ${vehicle.model ?? ''}`.trim(),
      inspectorId: user.id,
      inspectorName: user.name || '',
      inspectorRole: user.role,
      score: Math.trunc(clampNumber(body.score, 0, 100, 80)),
      summary: sanitize(body.summary, 1000),
      checklistItems: Array.isArray(body.checklistItems) ? body.checklistItems : [],
      inspectionDate: now.toISOString().slice(0, 10),
      createdAt: now,
    };

    const ins = await db.collection('vehicleInspections').insertOne(doc);
    doc._id = ins.insertedId;

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'inspection.create',
      targetId: ins.insertedId.toHexString(),
      targetType: 'vehicleInspection',
    });

    return jsonResponse({ item: doc }, 201);
  });
