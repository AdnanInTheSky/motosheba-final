import type { APIRoute } from 'astro';
import type { ObjectId } from 'mongodb';
import { handleApi, jsonResponse } from '../../lib/api-response';
import { getDb } from '../../lib/mongodb';
import { toObjectId } from '../../lib/serializers';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const url = new URL(request.url);
    const ids = url.searchParams.get('ids');

    const oids: ObjectId[] = [];
    if (ids) {
      for (const raw of ids.split(',').slice(0, 3)) {
        const oid = toObjectId(raw.trim());
        if (oid) oids.push(oid);
      }
    }

    const items = oids.length
      ? await db.collection('listings').find({ _id: { $in: oids } }).limit(3).toArray()
      : await db
          .collection('listings')
          .find({ status: 'approved' })
          .sort({ createdAt: -1 })
          .limit(3)
          .toArray();

    return jsonResponse({ items });
  });
