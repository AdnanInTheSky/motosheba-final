import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireAuth } from '../../../lib/auth';
import { getSmsConfig } from '../../../lib/integrations/bulksmsbd';
import { getResendConfig } from '../../../lib/integrations/resend';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { clampNumber, sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const url = new URL(request.url);
    const sp = url.searchParams;

    const pageNum = Math.trunc(clampNumber(sp.get('page') ?? '1', 1, 500, 1));
    const limitNum = Math.trunc(clampNumber(sp.get('limit') ?? '25', 1, 100, 25));
    const allItems = sp.get('all');
    const channel = sp.get('channel');
    const status = sp.get('status');

    const filt: Record<string, any> = {};
    if (!(user.role === 'admin' && allItems === 'true')) {
      filt.userId = user.id;
    }
    if (channel) {
      filt.channel = sanitize(channel, 20);
    }
    if (status) {
      filt.status = sanitize(status, 30);
    }

    const [total, items, unreadCount] = await Promise.all([
      db.collection('notifications').countDocuments(filt),
      db
        .collection('notifications')
        .find(filt)
        .sort({ createdAt: -1 })
        .skip((pageNum - 1) * limitNum)
        .limit(limitNum)
        .toArray(),
      db.collection('notifications').countDocuments({
        userId: user.id,
        channel: 'in_app',
        read: { $ne: true },
      }),
    ]);

    return jsonResponse({
      items,
      unreadCount,
      providers: {
        sms: getSmsConfig(),
        email: getResendConfig(),
      },
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        pages: Math.max(1, Math.ceil(total / limitNum)),
      },
    });
  });

export const PATCH: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);
    const now = utcNow();

    if (body.markAllRead) {
      await db
        .collection('notifications')
        .updateMany(
          { userId: user.id, read: { $ne: true } },
          { $set: { read: true, updatedAt: now } }
        );
      return jsonResponse({ ok: true });
    }

    const nid = toObjectId(body.id);
    if (!nid) {
      throw new AppError(400, 'Valid notification id or markAllRead is required');
    }

    const filt: Record<string, any> = { _id: nid };
    if (user.role !== 'admin') {
      filt.userId = user.id;
    }

    await db.collection('notifications').updateOne(filt, { $set: { read: true, updatedAt: now } });
    return jsonResponse({ ok: true });
  });
