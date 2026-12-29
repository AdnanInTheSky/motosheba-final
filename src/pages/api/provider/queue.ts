import type { APIRoute } from 'astro';
import { handleApi, jsonResponse } from '../../../lib/api-response';
import { requireRoles } from '../../../lib/auth';
import { getDb } from '../../../lib/mongodb';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    await requireRoles(request, db, ['provider', 'admin']);

    const items = await db
      .collection('applications')
      .find({})
      .sort({ createdAt: -1 })
      .limit(100)
      .toArray();

    return jsonResponse({
      isSimulated: true,
      notice:
        'Simulated Underwriter Queue — decisions update MotoSheba application records in MongoDB.',
      items,
    });
  });
