import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse } from '../../../lib/api-response';
import { requireAuth } from '../../../lib/auth';
import { getDb } from '../../../lib/mongodb';
import { toObjectId } from '../../../lib/serializers';

export const GET: APIRoute = async ({ request, url }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);

    const allItems = url.searchParams.get('all');
    const filt = user.role === 'admin' && allItems === 'true' ? {} : { userId: user.id };

    const items = await db
      .collection('matchingResults')
      .find(filt)
      .sort({ createdAt: -1 })
      .limit(50)
      .toArray();

    return jsonResponse({ items });
  });

export const DELETE: APIRoute = async ({ request, url }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);

    const id = url.searchParams.get('id');
    const oid = toObjectId(id);
    if (!oid) {
      throw new AppError(400, 'Valid id is required');
    }

    const filt: Record<string, any> = { _id: oid };
    if (user.role !== 'admin') {
      filt.userId = user.id;
    }

    await db.collection('matchingResults').deleteOne(filt);
    return jsonResponse({ ok: true });
  });
