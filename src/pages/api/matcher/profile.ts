import type { APIRoute } from 'astro';
import { handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireAuth, writeAuditLog } from '../../../lib/auth';
import { normalizeFinancialProfile } from '../../../lib/domain/matcher-engine';
import { getDb } from '../../../lib/mongodb';
import { utcNow } from '../../../lib/serializers';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const profile = await db.collection('financialProfiles').findOne({ userId: user.id });
    return jsonResponse({ profile });
  });

const saveMatcherProfile: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);

    const norm = normalizeFinancialProfile(body);
    const now = utcNow();

    await db.collection('financialProfiles').updateOne(
      { userId: user.id },
      {
        $set: { ...norm, userId: user.id, updatedAt: now },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true }
    );

    const profile = await db.collection('financialProfiles').findOne({ userId: user.id });
    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'matcher.profile_save',
      targetId: user.id,
      targetType: 'financialProfile',
    });

    return jsonResponse({ ok: true, profile });
  });

export const POST = saveMatcherProfile;
export const PUT = saveMatcherProfile;
export const PATCH = saveMatcherProfile;
