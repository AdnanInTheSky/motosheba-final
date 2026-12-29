import type { APIRoute } from 'astro';
import { handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireAuth } from '../../../lib/auth';
import { getUserPreferences } from '../../../lib/domain/notifications';
import { getDb } from '../../../lib/mongodb';
import { utcNow } from '../../../lib/serializers';
import { sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const prefs = await getUserPreferences(db, user.id);
    return jsonResponse({ preferences: prefs });
  });

export const PATCH: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);

    const current = await getUserPreferences(db, user.id);
    const cats: Record<string, boolean> = { ...(current.categories || {}) };
    if (body.categories && typeof body.categories === 'object' && !Array.isArray(body.categories)) {
      for (const [k, v] of Object.entries(body.categories)) {
        cats[sanitize(k, 40)] = Boolean(v);
      }
    }

    const now = utcNow();
    const updateDoc = {
      userId: user.id,
      smsEnabled: 'smsEnabled' in body ? Boolean(body.smsEnabled) : Boolean(current.smsEnabled ?? true),
      emailEnabled:
        'emailEnabled' in body ? Boolean(body.emailEnabled) : Boolean(current.emailEnabled ?? true),
      inAppEnabled:
        'inAppEnabled' in body ? Boolean(body.inAppEnabled) : Boolean(current.inAppEnabled ?? true),
      categories: cats,
      updatedAt: now,
    };

    await db.collection('notificationPreferences').updateOne(
      { userId: user.id },
      { $set: updateDoc, $setOnInsert: { createdAt: now } },
      { upsert: true }
    );

    const prefs = await getUserPreferences(db, user.id);
    return jsonResponse({ ok: true, preferences: prefs });
  });
