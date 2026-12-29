import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireRoles, writeAuditLog } from '../../../lib/auth';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { clampNumber, sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ params }) =>
  handleApi(async () => {
    const db = await getDb();
    const oid = toObjectId(params.id);
    if (!oid) {
      throw new AppError(400, 'Invalid listing ID');
    }

    const item = await db.collection('listings').findOne({ _id: oid });
    if (!item) {
      throw new AppError(404, 'Listing not found');
    }

    const sellerProfile = await db.collection('profiles').findOne({ userId: item.sellerId });
    let passportId: string | null = null;
    let digitalInspection: Record<string, any> | null = null;

    if (item.chassisNo) {
      const veh = await db
        .collection('vehicles')
        .findOne({ chassisNo: item.chassisNo, publicPassportEnabled: true });
      if (veh) {
        passportId = veh._id.toHexString();
        digitalInspection = await db.collection('digitalInspections').findOne(
          { vehicleId: passportId, status: 'submitted' },
          { projection: { responses: 0 }, sort: { inspectionDate: -1 } }
        );
      }
    }

    return jsonResponse({
      item,
      sellerProfile,
      passportId,
      digitalInspection,
    });
  });

export const PATCH: APIRoute = async ({ params, request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['seller', 'dealer', 'admin']);
    const oid = toObjectId(params.id);
    if (!oid) {
      throw new AppError(400, 'Invalid listing ID');
    }

    const item = await db.collection('listings').findOne({ _id: oid });
    if (!item) {
      throw new AppError(404, 'Listing not found');
    }
    if (item.sellerId !== user.id && user.role !== 'admin') {
      throw new AppError(403, 'Forbidden');
    }

    const body = await readJsonBody(request);
    const updates: Record<string, any> = { updatedAt: utcNow() };

    if (body.title) {
      updates.title = sanitize(body.title, 160);
    }
    if ('price' in body) {
      updates.price = Math.round(clampNumber(body.price, 50_000, 500_000_000, item.price ?? 0));
    }
    if ('description' in body) {
      updates.description = sanitize(body.description, 2000);
    }
    if (body.city) {
      updates.city = sanitize(body.city, 60);
    }
    if ('mileageKm' in body) {
      updates.mileageKm = Math.trunc(clampNumber(body.mileageKm, 0, 1_500_000, item.mileageKm ?? 0));
    }
    if (body.status) {
      let reqStatus = sanitize(body.status, 30);
      if (reqStatus === 'approved' && user.role !== 'admin') {
        reqStatus = 'pending_review';
      }
      updates.status = reqStatus;
    }

    await db.collection('listings').updateOne({ _id: oid }, { $set: updates });
    const updated = await db.collection('listings').findOne({ _id: oid });

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'listing.update',
      targetId: oid.toHexString(),
      targetType: 'listing',
    });

    return jsonResponse({ item: updated });
  });
