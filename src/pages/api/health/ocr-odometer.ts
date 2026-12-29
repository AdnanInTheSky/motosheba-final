import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireAuth, writeAuditLog } from '../../../lib/auth';
import { computeVehicleHealth } from '../../../lib/domain/predictive';
import { scanOdometerImage } from '../../../lib/integrations/google-vision';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { sanitize } from '../../../lib/validation';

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

    const scan = await scanOdometerImage({
      imageBase64: String(body.imageBase64 || ''),
      ocrTextHint: sanitize(body.ocrTextHint, 200),
      currentMileageKm: Math.trunc(Number(vehicle.mileageKm) || 0),
      fileName: sanitize(body.fileName, 120),
    });

    const detectedKm = Math.trunc(Number(scan.detectedKm));
    const now = utcNow();
    const vidStr = vid.toHexString();

    await db.collection('vehicles').updateOne(
      { _id: vid },
      { $set: { mileageKm: detectedKm, lastOcrScanAt: now, updatedAt: now } }
    );
    vehicle.mileageKm = detectedKm;

    const baseline = await db.collection('maintenanceBaselines').findOne({ vehicleId: vidStr });
    if (baseline) {
      baseline.currentKm = detectedKm;
      await db
        .collection('maintenanceBaselines')
        .updateOne({ vehicleId: vidStr }, { $set: { currentKm: detectedKm, updatedAt: now } });
    }

    const health = computeVehicleHealth(vehicle, baseline);

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'health.ocr_odometer',
      targetId: vidStr,
      targetType: 'vehicle',
      details: { detectedKm, provider: scan.provider },
    });

    return jsonResponse({
      ok: true,
      provider: scan.provider,
      detectedKm,
      rawDetectedText: scan.rawDetectedText,
      disclaimer: scan.disclaimer,
      health,
    });
  });
