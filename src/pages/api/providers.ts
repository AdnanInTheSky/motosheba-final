import type { APIRoute } from 'astro';
import { handleApi, jsonResponse } from '../../lib/api-response';
import { getDb } from '../../lib/mongodb';
import { sanitize } from '../../lib/validation';

export const GET: APIRoute = async ({ url }) =>
  handleApi(async () => {
    const db = await getDb();
    const type = url.searchParams.get('type');
    const filt = type ? { type: sanitize(type, 30) } : {};
    const items = await db.collection('providers').find(filt).sort({ name: 1 }).limit(100).toArray();
    return jsonResponse({ items });
  });
