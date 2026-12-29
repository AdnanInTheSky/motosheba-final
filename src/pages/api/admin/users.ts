import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireRoles, VALID_ROLES, writeAuditLog } from '../../../lib/auth';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    await requireRoles(request, db, ['admin']);
    const items = await db
      .collection('users')
      .find({}, { projection: { passwordHash: 0 } })
      .sort({ createdAt: -1 })
      .limit(100)
      .toArray();
    return jsonResponse({ items });
  });

export const PATCH: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const adminUser = await requireRoles(request, db, ['admin']);
    const body = await readJsonBody(request);
    const uid = toObjectId(body.id);
    if (!uid) throw new AppError(400, 'Valid user id is required');

    const updates: Record<string, any> = { updatedAt: utcNow() };
    if ((VALID_ROLES as readonly string[]).includes(body.role)) updates.role = body.role;
    if (body.status === 'active' || body.status === 'suspended') updates.status = body.status;
    if ('verified' in body) updates.verified = Boolean(body.verified);

    const res = await db.collection('users').updateOne({ _id: uid }, { $set: updates });
    if (res.matchedCount === 0) throw new AppError(404, 'User not found');

    const { updatedAt: _u, ...details } = updates;
    await writeAuditLog(db, {
      actorId: adminUser.id,
      actorRole: adminUser.role,
      action: 'admin.user_update',
      targetId: uid.toHexString(),
      targetType: 'user',
      details,
    });
    return jsonResponse({ ok: true });
  });
