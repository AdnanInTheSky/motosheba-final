import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse } from '../../../lib/api-response';
import { requireRoles } from '../../../lib/auth';
import { computeGarageEvidence } from '../../../lib/domain/finance-helpers';
import { getDb } from '../../../lib/mongodb';
import { toObjectId } from '../../../lib/serializers';

export const GET: APIRoute = async ({ request, url }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['garage', 'provider', 'admin']);

    const garageId = url.searchParams.get('garageId');
    let garage: Record<string, any> | null = null;
    if (garageId) {
      const oid = toObjectId(garageId);
      if (oid) {
        garage = await db.collection('garages').findOne({ _id: oid });
      }
    } else if (user.role === 'garage') {
      garage = await db.collection('garages').findOne({ ownerId: user.id });
    }

    if (!garage) {
      throw new AppError(404, 'Garage not found');
    }
    if (user.role === 'garage' && garage.ownerId !== user.id) {
      throw new AppError(403, 'Forbidden');
    }

    const evidence = await computeGarageEvidence(db, garage._id.toHexString());
    return jsonResponse({
      garage: {
        _id: garage._id,
        name: garage.name ?? null,
        verified: Boolean(garage.verified),
      },
      evidence,
    });
  });
