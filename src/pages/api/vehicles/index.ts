import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireAuth, writeAuditLog } from '../../../lib/auth';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { clampNumber, sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const url = new URL(request.url);
    const id = url.searchParams.get('id');
    const allItems = url.searchParams.get('all');

    if (id) {
      const oid = toObjectId(id);
      if (!oid) {
        throw new AppError(400, 'Invalid vehicle ID');
      }
      const vehicle = await db.collection('vehicles').findOne({ _id: oid });
      if (!vehicle) {
        throw new AppError(404, 'Vehicle not found');
      }
      if (
        vehicle.ownerId !== user.id &&
        !['admin', 'garage'].includes(user.role) &&
        !vehicle.publicPassportEnabled
      ) {
        throw new AppError(403, 'Forbidden');
      }

      const vidStr = vehicle._id.toHexString();
      const [serviceRecords, inspections] = await Promise.all([
        db
          .collection('serviceRecords')
          .find({ vehicleId: vidStr })
          .sort({ serviceDate: -1 })
          .limit(100)
          .toArray(),
        db
          .collection('vehicleInspections')
          .find({ vehicleId: vidStr })
          .sort({ inspectionDate: -1 })
          .limit(50)
          .toArray(),
      ]);

      return jsonResponse({ vehicle, serviceRecords, inspections });
    }

    const filt: Record<string, any> = {};
    let projection: Record<string, any> | undefined;
    if (allItems === 'true' && ['admin', 'garage'].includes(user.role)) {
      if (user.role === 'garage') {
        projection = { ownerName: 0 };
      }
    } else {
      filt.ownerId = user.id;
    }

    const items = await db
      .collection('vehicles')
      .find(filt, projection ? { projection } : undefined)
      .sort({ createdAt: -1 })
      .limit(100)
      .toArray();

    return jsonResponse({ items });
  });

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);

    const make = sanitize(body.make, 60);
    const model = sanitize(body.model, 80);
    const regNo = sanitize(body.registrationNumber, 60).toUpperCase();
    const chassisNo = sanitize(body.chassisNo, 80).toUpperCase();

    if (!make || !model || !regNo) {
      throw new AppError(400, 'make, model, and registrationNumber are required');
    }

    const existing = await db.collection('vehicles').findOne({ registrationNumber: regNo });
    if (existing) {
      throw new AppError(409, 'A vehicle with this registration number is already registered');
    }

    const now = utcNow();
    const brta =
      body.brtaExpiries && typeof body.brtaExpiries === 'object' && !Array.isArray(body.brtaExpiries)
        ? body.brtaExpiries
        : {};

    const doc: Record<string, any> = {
      ownerId: user.id,
      ownerName: user.name || '',
      registrationNumber: regNo,
      chassisNo,
      make,
      model,
      year: Math.trunc(clampNumber(body.year, 1980, 2030, 2020)),
      mileageKm: Math.trunc(clampNumber(body.mileageKm, 0, 2_000_000, 0)),
      brtaExpiries: {
        taxTokenExpiry: sanitize(brta.taxTokenExpiry, 30) || null,
        fitnessExpiry: sanitize(brta.fitnessExpiry, 30) || null,
        insuranceExpiry: sanitize(brta.insuranceExpiry, 30) || null,
      },
      lastExpiryAlertSentAt: null,
      publicPassportEnabled:
        body.publicPassportEnabled === undefined ? true : Boolean(body.publicPassportEnabled),
      documents: [],
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('vehicles').insertOne(doc);
    doc._id = ins.insertedId;

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'vehicle.register',
      targetId: ins.insertedId.toHexString(),
      targetType: 'vehicle',
      details: { registrationNumber: regNo },
    });

    return jsonResponse({ vehicle: doc }, 201);
  });

export const PATCH: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);

    const vid = toObjectId(body.vehicleId || body.id);
    if (!vid) {
      throw new AppError(400, 'Valid vehicleId is required');
    }

    const vehicle = await db.collection('vehicles').findOne({ _id: vid });
    if (!vehicle) {
      throw new AppError(404, 'Vehicle not found');
    }
    if (vehicle.ownerId !== user.id && user.role !== 'admin') {
      throw new AppError(403, 'Forbidden');
    }

    const now = utcNow();
    const updates: Record<string, any> = { updatedAt: now };

    if ('publicPassportEnabled' in body) {
      updates.publicPassportEnabled = Boolean(body.publicPassportEnabled);
    }
    if ('mileageKm' in body) {
      updates.mileageKm = Math.trunc(
        clampNumber(body.mileageKm, 0, 2_000_000, vehicle.mileageKm ?? 0)
      );
    }
    if (
      body.brtaExpiries &&
      typeof body.brtaExpiries === 'object' &&
      !Array.isArray(body.brtaExpiries)
    ) {
      const curBrta = vehicle.brtaExpiries || {};
      const brta = body.brtaExpiries;
      updates.brtaExpiries = {
        taxTokenExpiry: sanitize(brta.taxTokenExpiry, 30) || curBrta.taxTokenExpiry || null,
        fitnessExpiry: sanitize(brta.fitnessExpiry, 30) || curBrta.fitnessExpiry || null,
        insuranceExpiry: sanitize(brta.insuranceExpiry, 30) || curBrta.insuranceExpiry || null,
      };
    }

    const updateOps: Record<string, any> = { $set: updates };
    if (
      body.addDocument &&
      typeof body.addDocument === 'object' &&
      !Array.isArray(body.addDocument)
    ) {
      const d = body.addDocument;
      updateOps.$push = {
        documents: {
          type: sanitize(d.type, 60) || 'document',
          url: sanitize(d.url, 500),
          uploadedAt: now,
        },
      };
    }

    await db.collection('vehicles').updateOne({ _id: vid }, updateOps);

    if (
      body.addOwnerRecord &&
      typeof body.addOwnerRecord === 'object' &&
      !Array.isArray(body.addOwnerRecord)
    ) {
      const rec = body.addOwnerRecord;
      await db.collection('serviceRecords').insertOne({
        bookingId: null,
        vehicleId: vid.toHexString(),
        garageId: null,
        garageName: sanitize(rec.garageName, 120) || 'Owner Self-Reported',
        workCompleted: sanitize(rec.workCompleted, 500) || 'Routine service',
        partsUsed: sanitize(rec.partsUsed, 300),
        invoiceTotal: Math.round(clampNumber(rec.invoiceTotal, 0, 5_000_000, 0)),
        serviceDate: sanitize(rec.serviceDate, 30) || now.toISOString().slice(0, 10),
        provenanceStatus: 'owner_reported',
        submittedBy: user.id,
        createdAt: now,
      });
    }

    const updated = await db.collection('vehicles').findOne({ _id: vid });
    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'vehicle.update',
      targetId: vid.toHexString(),
      targetType: 'vehicle',
    });

    return jsonResponse({ ok: true, vehicle: updated });
  });
