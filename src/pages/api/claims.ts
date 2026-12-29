import type { APIRoute } from 'astro';
import { handleApi, jsonResponse, readJsonBody } from '../../lib/api-response';
import { requireAuth, writeAuditLog } from '../../lib/auth';
import { getDb } from '../../lib/mongodb';
import { utcNow } from '../../lib/serializers';
import { clampNumber, sanitize } from '../../lib/validation';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);

    const filt: Record<string, any> = { type: 'claim' };
    if (user.role !== 'admin' && user.role !== 'provider') {
      filt.applicantId = user.id;
    }

    const items = await db
      .collection('applications')
      .find(filt)
      .sort({ createdAt: -1 })
      .limit(100)
      .toArray();

    return jsonResponse({ items });
  });

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);

    const now = utcNow();
    const doc: Record<string, any> = {
      type: 'claim',
      applicantId: user.id,
      applicantName: user.name || '',
      providerName: sanitize(body.providerName, 120) || 'Insurance Partner',
      policyNumber: sanitize(body.policyNumber, 60),
      incidentDate: sanitize(body.incidentDate, 30),
      incidentType: sanitize(body.incidentType, 60) || 'Accident',
      estimatedCost: Math.round(clampNumber(body.estimatedCost, 0, 50_000_000, 0)),
      notes: sanitize(body.notes, 1000),
      hasPhotos: Boolean(body.hasPhotos),
      hasGd: Boolean(body.hasGd),
      status: 'submitted',
      statusHistory: [{ status: 'submitted', note: 'Claim packet submitted', at: now }],
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('applications').insertOne(doc);
    doc._id = ins.insertedId;

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'claim.create',
      targetId: ins.insertedId.toHexString(),
      targetType: 'application',
    });

    return jsonResponse({ item: doc }, 201);
  });
