import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { getOptionalUser, requireRoles, writeAuditLog } from '../../../lib/auth';
import {
  compileVehicleHistory,
  computeInspectionSummary,
  mergeResponses,
  validateImageRef,
} from '../../../lib/domain/template-150';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { clampNumber, sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ params, request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await getOptionalUser(request, db);
    const oid = toObjectId(params.id);
    if (!oid) {
      throw new AppError(400, 'Invalid inspection ID');
    }

    const insp = await db.collection('digitalInspections').findOne({ _id: oid });
    if (!insp) {
      throw new AppError(404, 'Digital inspection not found');
    }

    const vidOid = toObjectId(insp.vehicleId);
    const vehicle = vidOid ? await db.collection('vehicles').findOne({ _id: vidOid }) : null;
    if (!vehicle) {
      throw new AppError(404, 'Linked vehicle not found');
    }

    const canAccess = Boolean(
      (user && (user.role === 'admin' || user.role === 'garage' || vehicle.ownerId === user.id)) ||
        (vehicle.publicPassportEnabled && insp.status === 'submitted')
    );
    if (!canAccess) {
      throw new AppError(403, 'Forbidden');
    }

    const includePii = Boolean(user && (user.role === 'admin' || vehicle.ownerId === user.id));
    const history = await compileVehicleHistory(db, vehicle, {
      includeOwnerPii: includePii,
      excludeInspectionId: oid.toHexString(),
    });

    const reports = await db
      .collection('inspectionReports')
      .find({ inspectionId: oid.toHexString() })
      .sort({ generatedAt: -1 })
      .limit(10)
      .toArray();

    return jsonResponse({ inspection: insp, vehicle, history, reports });
  });

export const PATCH: APIRoute = async ({ params, request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['garage', 'admin']);
    const oid = toObjectId(params.id);
    if (!oid) {
      throw new AppError(400, 'Invalid inspection ID');
    }

    const insp = await db.collection('digitalInspections').findOne({ _id: oid });
    if (!insp) {
      throw new AppError(404, 'Digital inspection not found');
    }
    if (insp.status === 'submitted') {
      throw new AppError(400, 'Submitted inspections are locked and cannot be modified');
    }
    if (user.role !== 'admin' && insp.inspectorId !== user.id) {
      throw new AppError(403, 'Only the assigned inspector or admin can edit this draft');
    }

    const body = await readJsonBody(request);
    const now = utcNow();
    const responses = mergeResponses(insp.responses, body.responses);
    const summary = computeInspectionSummary(responses);

    const updates: Record<string, any> = {
      responses,
      summary,
      updatedAt: now,
    };

    if ('mileageKm' in body) {
      const km = Math.trunc(clampNumber(body.mileageKm, 0, 2_000_000, insp.mileageKm ?? 0));
      updates.mileageKm = km;
      const vidOid = toObjectId(insp.vehicleId);
      if (vidOid) {
        await db
          .collection('vehicles')
          .updateOne({ _id: vidOid, mileageKm: { $lt: km } }, { $set: { mileageKm: km, updatedAt: now } });
      }
    }
    if ('notes' in body) {
      updates.notes = sanitize(body.notes, 1500);
    }
    if ('inspectionDate' in body) {
      updates.inspectionDate = sanitize(body.inspectionDate, 30);
    }
    if ('vehicleImageUrl' in body) {
      updates.vehicleImageUrl = validateImageRef(body.vehicleImageUrl);
    }
    if (Array.isArray(body.supportingImages)) {
      updates.supportingImages = body.supportingImages
        .slice(0, 10)
        .map((img: unknown) => validateImageRef(img))
        .filter(Boolean);
    }
    if (body.submit || body.status === 'submitted') {
      updates.status = 'submitted';
      updates.submittedAt = now;
    }

    await db.collection('digitalInspections').updateOne({ _id: oid }, { $set: updates });
    const updated = await db.collection('digitalInspections').findOne({ _id: oid });

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'digital_inspection.update',
      targetId: oid.toHexString(),
      targetType: 'digitalInspection',
      details: { status: updated?.status },
    });

    return jsonResponse({ ok: true, item: updated });
  });
