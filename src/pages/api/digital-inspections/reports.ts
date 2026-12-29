import crypto from 'node:crypto';
import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { getOptionalUser, requireAuth, writeAuditLog } from '../../../lib/auth';
import { compareInspections } from '../../../lib/domain/template-150';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await getOptionalUser(request, db);
    const url = new URL(request.url);
    const compareIds = url.searchParams.get('compareIds');
    const vehicleId = url.searchParams.get('vehicleId');
    const inspectionId = url.searchParams.get('inspectionId');

    if (compareIds) {
      const parts = compareIds
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      if (parts.length !== 2) {
        throw new AppError(400, 'compareIds must contain two inspection IDs separated by comma');
      }
      const oid1 = toObjectId(parts[0]);
      const oid2 = toObjectId(parts[1]);
      if (!oid1 || !oid2) {
        throw new AppError(400, 'Invalid inspection IDs');
      }
      const [i1, i2] = await Promise.all([
        db.collection('digitalInspections').findOne({ _id: oid1 }),
        db.collection('digitalInspections').findOne({ _id: oid2 }),
      ]);
      if (!i1 || !i2) {
        throw new AppError(404, 'One or both inspections not found');
      }
      return jsonResponse({ comparison: compareInspections(i1, i2) });
    }

    const filt: Record<string, any> = {};
    if (vehicleId) {
      filt.vehicleId = sanitize(vehicleId, 60);
    }
    if (inspectionId) {
      filt.inspectionId = sanitize(inspectionId, 60);
    }
    if (!user && !vehicleId) {
      throw new AppError(401, 'Authentication required');
    }

    const items = await db
      .collection('inspectionReports')
      .find(filt)
      .sort({ generatedAt: -1 })
      .limit(50)
      .toArray();

    return jsonResponse({ items });
  });

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);

    const iid = toObjectId(body.inspectionId);
    if (!iid) {
      throw new AppError(400, 'Valid inspectionId is required');
    }

    const insp = await db.collection('digitalInspections').findOne({ _id: iid });
    if (!insp) {
      throw new AppError(404, 'Digital inspection not found');
    }

    const now = utcNow();
    const reportId = `MSR-${now.getUTCFullYear()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const doc: Record<string, any> = {
      reportId,
      inspectionId: iid.toHexString(),
      vehicleId: insp.vehicleId,
      verificationCode: insp.referenceCode,
      reportVersion: '1.0',
      summary: insp.summary,
      generatedBy: user.id,
      generatedAt: now,
    };

    const ins = await db.collection('inspectionReports').insertOne(doc);
    doc._id = ins.insertedId;

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'digital_inspection.report_generate',
      targetId: reportId,
      targetType: 'inspectionReport',
    });

    return jsonResponse(
      {
        report: doc,
        downloadUrl: `/api/digital-inspections/export-pdf?reportId=${reportId}`,
      },
      201
    );
  });
