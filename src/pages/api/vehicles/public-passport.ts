import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse } from '../../../lib/api-response';
import { getDb } from '../../../lib/mongodb';
import { toObjectId } from '../../../lib/serializers';
import { sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const url = new URL(request.url);
    const rawId = sanitize(url.searchParams.get('id'), 100);
    if (!rawId) {
      throw new AppError(400, 'Vehicle id, registration number, or chassis number is required');
    }

    const oid = toObjectId(rawId);
    const orClauses: Array<Record<string, any>> = [
      { registrationNumber: rawId.toUpperCase() },
      { chassisNo: rawId.toUpperCase() },
    ];
    if (oid) {
      orClauses.unshift({ _id: oid });
    }

    const vehicle = await db.collection('vehicles').findOne({ $or: orClauses });
    if (!vehicle) {
      throw new AppError(404, 'Vehicle passport not found');
    }
    if (!vehicle.publicPassportEnabled) {
      throw new AppError(403, 'Public passport sharing is disabled for this vehicle');
    }

    const vidStr = vehicle._id.toHexString();
    const safeVehicle = {
      _id: vehicle._id,
      registrationNumber: vehicle.registrationNumber,
      chassisNo: vehicle.chassisNo,
      make: vehicle.make,
      model: vehicle.model,
      year: vehicle.year,
      mileageKm: vehicle.mileageKm,
      brtaExpiries: vehicle.brtaExpiries,
      publicPassportEnabled: true,
      createdAt: vehicle.createdAt,
    };

    const [serviceRecords, inspections, digitalInspections] = await Promise.all([
      db
        .collection('serviceRecords')
        .find({ vehicleId: vidStr, provenanceStatus: 'verified' })
        .sort({ serviceDate: -1 })
        .limit(100)
        .toArray(),
      db
        .collection('vehicleInspections')
        .find({ vehicleId: vidStr })
        .sort({ inspectionDate: -1 })
        .limit(50)
        .toArray(),
      db
        .collection('digitalInspections')
        .find({ vehicleId: vidStr, status: 'submitted' }, { projection: { responses: 0 } })
        .sort({ inspectionDate: -1 })
        .limit(10)
        .toArray(),
    ]);

    return jsonResponse({
      publicMode: true,
      privacyNotice: 'Owner personal contact details are redacted in Public Passport view.',
      vehicle: safeVehicle,
      serviceRecords,
      inspections,
      digitalInspections,
    });
  });
