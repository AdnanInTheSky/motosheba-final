import type { APIRoute } from 'astro';
import { handleApi, jsonResponse } from '../../../lib/api-response';
import { requireRoles } from '../../../lib/auth';
import { getDb } from '../../../lib/mongodb';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    await requireRoles(request, db, ['admin']);
    const items = await db.collection('auditLogs').find({}).sort({ at: -1 }).limit(150).toArray();
    return jsonResponse({ items });
  });
