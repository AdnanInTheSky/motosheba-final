import type { APIRoute } from 'astro';
import { handleApi, jsonResponse } from '../../../lib/api-response';
import { requireAuth } from '../../../lib/auth';
import { getPaystationConfig } from '../../../lib/integrations/paystation';
import { getDb } from '../../../lib/mongodb';
import { clampNumber, sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const url = new URL(request.url);
    const sp = url.searchParams;

    const filt: Record<string, any> = user.role === 'admin' ? {} : { userId: user.id };
    const status = sp.get('status');
    const purpose = sp.get('purpose');
    if (status) {
      filt.status = sanitize(status, 30);
    }
    if (purpose) {
      filt.purpose = sanitize(purpose, 50);
    }

    const pageNum = Math.trunc(clampNumber(sp.get('page') ?? '1', 1, 500, 1));
    const limitNum = Math.trunc(clampNumber(sp.get('limit') ?? '20', 1, 100, 20));

    const [total, items] = await Promise.all([
      db.collection('payments').countDocuments(filt),
      db
        .collection('payments')
        .find(filt)
        .sort({ createdAt: -1 })
        .skip((pageNum - 1) * limitNum)
        .limit(limitNum)
        .toArray(),
    ]);

    const cfg = getPaystationConfig();
    return jsonResponse({
      gateway: 'paystation',
      environment: cfg.env,
      mode: cfg.mode,
      items,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        pages: Math.max(1, Math.ceil(total / limitNum)),
      },
    });
  });
