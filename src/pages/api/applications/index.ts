import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireAuth, writeAuditLog } from '../../../lib/auth';
import { getProviderAdapter } from '../../../lib/integrations/provider-adapter';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { clampNumber, sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ request, url }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);

    const filt: Record<string, any> =
      user.role === 'admin' || user.role === 'provider' ? {} : { applicantId: user.id };
    const type = url.searchParams.get('type');
    if (type) {
      filt.type = sanitize(type, 30);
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

    const appType = sanitize(body.type, 30) || 'finance';
    if (!['finance', 'insurance', 'claim', 'garage_finance'].includes(appType)) {
      throw new AppError(400, 'Invalid application type');
    }

    const provOid = toObjectId(body.providerId);
    const providerDoc = provOid ? await db.collection('providers').findOne({ _id: provOid }) : null;
    const adapter = getProviderAdapter(providerDoc);

    const now = utcNow();
    const doc: Record<string, any> = {
      type: appType,
      applicantId: user.id,
      applicantName: user.name || '',
      applicantEmail: user.email || '',
      providerId: providerDoc ? providerDoc._id.toHexString() : sanitize(body.providerId, 60) || null,
      providerName: providerDoc?.name || sanitize(body.providerName, 120) || 'MotoSheba Partner',
      vehicleTitle: sanitize(body.vehicleTitle, 160),
      chassisNo: sanitize(body.chassisNo, 80),
      requestedAmount: Math.round(clampNumber(body.requestedAmount, 0, 500_000_000, 0)),
      downPayment: Math.round(clampNumber(body.downPayment, 0, 500_000_000, 0)),
      termMonths: Math.trunc(clampNumber(body.termMonths ?? 60, 6, 120, 60)),
      monthlyIncome: Math.round(clampNumber(body.monthlyIncome, 0, 100_000_000, 0)),
      notes: sanitize(body.notes, 1000),
      checklist:
        Array.isArray(body.checklist) || (body.checklist && typeof body.checklist === 'object')
          ? body.checklist
          : [],
      status: 'submitted',
      statusHistory: [{ status: 'submitted', note: 'Application submitted', at: now }],
      createdAt: now,
      updatedAt: now,
    };

    const submission = await adapter.submitApplication(doc);
    doc.externalRef = submission.externalRef;
    doc.isSimulated = submission.isSimulated;
    doc.status = submission.status;
    doc.statusHistory.push({ status: submission.status, note: submission.message, at: now });

    const ins = await db.collection('applications').insertOne(doc);
    doc._id = ins.insertedId;

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'application.create',
      targetId: ins.insertedId.toHexString(),
      targetType: 'application',
    });

    return jsonResponse({ item: doc }, 201);
  });
