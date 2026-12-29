import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { getOptionalUser, requireRoles, writeAuditLog } from '../../../lib/auth';
import {
  TEMPLATE_VERSION,
  computeInspectionSummary,
  createInitialResponses,
  generateReferenceCode,
  mergeResponses,
  validateImageRef,
} from '../../../lib/domain/template-150';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { clampNumber, sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await getOptionalUser(request, db);
    const url = new URL(request.url);
    const vehicleId = url.searchParams.get('vehicleId');
    const mine = url.searchParams.get('mine');
    const status = url.searchParams.get('status');

    const filt: Record<string, any> = {};
    if (vehicleId) {
      const vidOid = toObjectId(vehicleId);
      const veh = vidOid ? await db.collection('vehicles').findOne({ _id: vidOid }) : null;
      if (!veh) {
        throw new AppError(404, 'Vehicle not found');
      }
      if (user && (user.role === 'admin' || user.role === 'garage' || veh.ownerId === user.id)) {
        filt.vehicleId = veh._id.toHexString();
      } else if (veh.publicPassportEnabled) {
        filt.vehicleId = veh._id.toHexString();
        filt.status = 'submitted';
      } else {
        throw new AppError(403, 'Forbidden');
      }
    } else {
      if (!user) {
        throw new AppError(401, 'Authentication required');
      }
      if (mine === 'true') {
        filt.inspectorId = user.id;
      } else if (user.role !== 'admin' && user.role !== 'garage') {
        const myVehicles = await db
          .collection('vehicles')
          .find({ ownerId: user.id }, { projection: { _id: 1 } })
          .limit(50)
          .toArray();
        filt.vehicleId = { $in: myVehicles.map((v) => v._id.toHexString()) };
      }
    }

    if ((status === 'draft' || status === 'submitted') && !('status' in filt)) {
      filt.status = status;
    }

    const items = await db
      .collection('digitalInspections')
      .find(filt, { projection: { responses: 0 } })
      .sort({ inspectionDate: -1, createdAt: -1 })
      .limit(60)
      .toArray();

    return jsonResponse({ items });
  });

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['garage', 'admin']);
    const body = await readJsonBody(request);

    const vid = toObjectId(body.vehicleId);
    if (!vid) {
      throw new AppError(400, 'Valid vehicleId is required');
    }

    const vehicle = await db.collection('vehicles').findOne({ _id: vid });
    if (!vehicle) {
      throw new AppError(404, 'Vehicle not found');
    }

    const profile = await db.collection('profiles').findOne({ userId: user.id });
    const responses = mergeResponses(createInitialResponses(), body.responses);
    const summary = computeInspectionSummary(responses);
    const now = utcNow();
    const mileageKm = Math.trunc(
      clampNumber(body.mileageKm ?? vehicle.mileageKm ?? 0, 0, 2_000_000, 0)
    );
    const status = body.submit ? 'submitted' : 'draft';

    const rawSupporting = Array.isArray(body.supportingImages) ? body.supportingImages.slice(0, 10) : [];
    const supporting = rawSupporting.map((img) => validateImageRef(img)).filter(Boolean);

    const doc: Record<string, any> = {
      referenceCode: generateReferenceCode(),
      templateVersion: TEMPLATE_VERSION,
      vehicleId: vid.toHexString(),
      vehicleLabel: `${vehicle.year ?? ''} ${vehicle.make ?? ''} ${vehicle.model ?? ''}`.trim(),
      registrationNumber: vehicle.registrationNumber || '',
      inspectorId: user.id,
      inspectorName: sanitize(body.inspectorName, 120) || user.name || '',
      inspectorOrganization:
        sanitize(body.inspectorOrganization, 140) ||
        profile?.businessName ||
        'MotoSheba Certified Workshop',
      inspectionDate: sanitize(body.inspectionDate, 30) || now.toISOString().slice(0, 10),
      mileageKm,
      notes: sanitize(body.notes, 1500),
      vehicleImageUrl: validateImageRef(body.vehicleImageUrl),
      supportingImages: supporting,
      responses,
      summary,
      status,
      submittedAt: status === 'submitted' ? now : null,
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('digitalInspections').insertOne(doc);
    doc._id = ins.insertedId;

    if (mileageKm > Math.trunc(Number(vehicle.mileageKm || 0))) {
      await db
        .collection('vehicles')
        .updateOne({ _id: vid }, { $set: { mileageKm, updatedAt: now } });
    }

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'digital_inspection.create',
      targetId: ins.insertedId.toHexString(),
      targetType: 'digitalInspection',
      details: { status, referenceCode: doc.referenceCode },
    });

    return jsonResponse({ item: doc }, 201);
  });
