import type { APIRoute } from 'astro';
import { handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireAuth, writeAuditLog } from '../../../lib/auth';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const profile = await db.collection('profiles').findOne({ userId: user.id });
    return jsonResponse({ user, profile });
  });

export const PATCH: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);
    const now = utcNow();

    const userUpdates: Record<string, any> = { updatedAt: now };
    if (body.name) userUpdates.name = sanitize(body.name, 120);
    if ('phone' in body) userUpdates.phone = sanitize(body.phone, 30);

    const oid = toObjectId(user.id);
    if (oid) {
      await db.collection('users').updateOne({ _id: oid }, { $set: userUpdates });
    }

    const profileUpdates: Record<string, any> = { updatedAt: now };
    for (const [field, maxLen] of [
      ['businessName', 140],
      ['licenseNo', 80],
      ['city', 60],
      ['bio', 400],
    ] as const) {
      if (field in body) profileUpdates[field] = sanitize(body[field], maxLen);
    }
    if (body.requestVerification) {
      profileUpdates.verificationStatus = 'pending';
    }

    await db.collection('profiles').updateOne(
      { userId: user.id },
      { $set: profileUpdates, $setOnInsert: { createdAt: now } },
      { upsert: true }
    );
    const profile = await db.collection('profiles').findOne({ userId: user.id });

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'profile.update',
      targetId: user.id,
      targetType: 'profile',
    });

    return jsonResponse({ ok: true, profile });
  });
