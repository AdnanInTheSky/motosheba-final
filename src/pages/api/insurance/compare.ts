import type { APIRoute } from 'astro';
import { handleApi, jsonResponse } from '../../../lib/api-response';
import { getDb } from '../../../lib/mongodb';

export const GET: APIRoute = async () =>
  handleApi(async () => {
    const db = await getDb();
    const items = await db
      .collection('providers')
      .find({ type: 'insurer' })
      .sort({ name: 1 })
      .limit(50)
      .toArray();
    return jsonResponse({ items });
  });
