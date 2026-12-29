import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireAuth, writeAuditLog } from '../../../lib/auth';
import { computeVehicleHealth } from '../../../lib/domain/predictive';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { clampNumber } from '../../../lib/validation';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const url = new URL(request.url);
    const vehicleId = url.searchParams.get('vehicleId');

    const filt = user.role === 'admin' ? {} : { ownerId: user.id };
    const vehicles = await db
      .collection('vehicles')
      .find(filt)
      .sort({ createdAt: -1 })
      .limit(50)
      .toArray();

    if (vehicles.length === 0) {
      return jsonResponse({
        vehicles: [],
        selected: null,
        baseline: null,
        health: null,
        logbook: [],
      });
    }

    let selected = vehicles[0];
    if (vehicleId) {
      const match = vehicles.find((v) => v._id.toHexString() === vehicleId);
      if (match) selected = match;
    }

    const vidStr = selected._id.toHexString();
    const [baseline, logbook] = await Promise.all([
      db.collection('maintenanceBaselines').findOne({ vehicleId: vidStr }),
      db
        .collection('serviceRecords')
        .find({ vehicleId: vidStr })
        .sort({ serviceDate: -1 })
        .limit(50)
        .toArray(),
    ]);

    const health = computeVehicleHealth(selected, baseline);

    return jsonResponse({
      vehicles,
      selected,
      baseline,
      health,
      logbook,
    });
  });

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);

    const vid = toObjectId(body.vehicleId);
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
    const currentKm = Math.trunc(
      clampNumber(body.currentKm ?? vehicle.mileageKm ?? 0, 0, 2_000_000, 0)
    );
    const vidStr = vid.toHexString();

    const baselineDoc: Record<string, any> = {
      vehicleId: vidStr,
      currentKm,
      dailyAvgKm: Math.trunc(clampNumber(body.dailyAvgKm ?? 35, 5, 400, 35)),
      dhakaTraffic: body.dhakaTraffic !== false,
      lastOilChangeKm: Math.trunc(clampNumber(body.lastOilChangeKm ?? 0, 0, currentKm, 0)),
      lastAirFilterKm: Math.trunc(clampNumber(body.lastAirFilterKm ?? 0, 0, currentKm, 0)),
      lastBrakePadsKm: Math.trunc(clampNumber(body.lastBrakePadsKm ?? 0, 0, currentKm, 0)),
      lastBrakeFluidKm: Math.trunc(clampNumber(body.lastBrakeFluidKm ?? 0, 0, currentKm, 0)),
      lastCoolantKm: Math.trunc(clampNumber(body.lastCoolantKm ?? 0, 0, currentKm, 0)),
      lastTransmissionKm: Math.trunc(clampNumber(body.lastTransmissionKm ?? 0, 0, currentKm, 0)),
      batteryAgeMonths: Math.trunc(clampNumber(body.batteryAgeMonths ?? 12, 0, 120, 12)),
      updatedAt: now,
    };

    await db.collection('maintenanceBaselines').updateOne(
      { vehicleId: vidStr },
      { $set: baselineDoc, $setOnInsert: { createdAt: now } },
      { upsert: true }
    );
    await db
      .collection('vehicles')
      .updateOne({ _id: vid }, { $set: { mileageKm: currentKm, updatedAt: now } });

    vehicle.mileageKm = currentKm;
    const health = computeVehicleHealth(vehicle, baselineDoc);

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'health.baseline_update',
      targetId: vidStr,
      targetType: 'vehicle',
      details: { currentKm, healthScore: health.healthScore },
    });

    return jsonResponse({ ok: true, baseline: baselineDoc, health });
  });
