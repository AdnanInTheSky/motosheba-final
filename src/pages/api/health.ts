import type { APIRoute } from 'astro';
import { config } from '../../lib/config';
import { getDb } from '../../lib/mongodb';
import { formatIso, utcNow } from '../../lib/serializers';
import { jsonResponse } from '../../lib/api-response';

export const GET: APIRoute = async () => {
  const timestamp = formatIso(utcNow());
  try {
    const db = await getDb();
    await db.command({ ping: 1 });
    return jsonResponse(
      {
        ok: true,
        service: 'motosheba-astro',
        database: config.MONGODB_DB,
        timestamp,
      },
      200
    );
  } catch (err: any) {
    return jsonResponse(
      {
        ok: false,
        service: 'motosheba-astro',
        error: String(err?.message ?? err),
        timestamp,
      },
      503
    );
  }
};
