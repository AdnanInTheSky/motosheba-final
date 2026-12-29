import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse } from '../../../lib/api-response';
import { DEFAULT_SLOTS, ensureGarageResources } from '../../../lib/domain/appointments';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const url = new URL(request.url);
    const garageId = url.searchParams.get('garageId');
    const date = url.searchParams.get('date');

    const gid = toObjectId(garageId);
    if (!gid) {
      throw new AppError(400, 'Valid garageId is required');
    }
    const garage = await db.collection('garages').findOne({ _id: gid });
    if (!garage) {
      throw new AppError(404, 'Garage not found');
    }

    const gidStr = gid.toHexString();
    const dateStr = sanitize(date, 20) || utcNow().toISOString().slice(0, 10);
    const [bays, mechanics] = await ensureGarageResources(db, gidStr);

    const booked = await db
      .collection('appointments')
      .find({
        garageId: gidStr,
        date: dateStr,
        status: { $in: ['pending', 'confirmed'] },
      })
      .limit(200)
      .toArray();

    const slots = DEFAULT_SLOTS.map(([startTime, endTime]) => {
      const busyBays = new Set(
        booked
          .filter((a) => a.startTime === startTime && a.bayId)
          .map((a) => String(a.bayId))
      );
      const busyMechs = new Set(
        booked
          .filter((a) => a.startTime === startTime && a.mechanicId)
          .map((a) => String(a.mechanicId))
      );

      const availBays = bays.filter((b) => !busyBays.has(String(b._id)));
      const availMechs = mechanics.filter((m) => !busyMechs.has(String(m._id)));

      return {
        startTime,
        endTime,
        available: availBays.length > 0 && availMechs.length > 0,
        availableBayCount: availBays.length,
        availableMechanicCount: availMechs.length,
        availableBays: availBays.map((b) => ({
          id: String(b._id),
          name: b.name,
          code: b.code,
        })),
        availableMechanics: availMechs.map((m) => ({
          id: String(m._id),
          name: m.name,
          specialty: m.specialty,
        })),
      };
    });

    return jsonResponse({ garage, date: dateStr, bays, mechanics, slots });
  });
