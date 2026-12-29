import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireRoles, writeAuditLog } from '../../../lib/auth';
import { DEFAULT_TEMPLATES } from '../../../lib/domain/notifications';
import { getDb } from '../../../lib/mongodb';
import { utcNow } from '../../../lib/serializers';
import { sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    await requireRoles(request, db, ['admin']);

    const customDocs = await db.collection('notificationTemplates').find({}).limit(200).toArray();
    const merged: Record<string, Record<string, any>> = {};
    for (const [k, v] of Object.entries(DEFAULT_TEMPLATES)) {
      merged[k] = { eventKey: k, ...v, active: true, isDefault: true };
    }
    for (const doc of customDocs) {
      const ek = doc.eventKey;
      if (ek) {
        merged[ek] = { ...(merged[ek] || {}), ...doc, isDefault: false };
      }
    }

    const items = Object.values(merged).sort((a, b) =>
      String(a.eventKey || '').localeCompare(String(b.eventKey || ''))
    );
    return jsonResponse({ items });
  });

const upsertTemplate: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['admin']);
    const body = await readJsonBody(request);

    const eventKey = sanitize(body.eventKey, 80);
    if (!eventKey) {
      throw new AppError(400, 'eventKey is required');
    }

    const now = utcNow();
    const updateDoc = {
      eventKey,
      category: sanitize(body.category, 40) || 'general',
      subject: sanitize(body.subject, 200) || 'MotoSheba Notification',
      sms: sanitize(body.sms, 480),
      email: sanitize(body.email, 2000),
      active: body.active !== false,
      updatedAt: now,
    };

    await db.collection('notificationTemplates').updateOne(
      { eventKey },
      { $set: updateDoc, $setOnInsert: { createdAt: now } },
      { upsert: true }
    );

    const item = await db.collection('notificationTemplates').findOne({ eventKey });

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'notification.template_upsert',
      targetId: eventKey,
      targetType: 'notificationTemplate',
    });

    return jsonResponse({ ok: true, item });
  });

export const POST: APIRoute = upsertTemplate;
export const PATCH: APIRoute = upsertTemplate;
