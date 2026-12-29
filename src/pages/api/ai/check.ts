import type { APIRoute } from 'astro';
import crypto from 'node:crypto';
import { handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireAuth, writeAuditLog } from '../../../lib/auth';
import { getDb } from '../../../lib/mongodb';
import { utcNow } from '../../../lib/serializers';
import { sanitize } from '../../../lib/validation';

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);

    const appName = sanitize(body.applicationName, 120);
    const docName = sanitize(body.documentName, 120);
    const appChassis = sanitize(body.applicationChassis, 80).toUpperCase();
    const docChassis = sanitize(body.documentChassis, 80).toUpperCase();
    const appAmt = Number(body.applicationAmount || 0);
    const docAmt = Number(body.documentAmount || 0);

    const flags: Array<Record<string, any>> = [];
    if (appName && docName && appName.toLowerCase() !== docName.toLowerCase()) {
      flags.push({
        code: 'NAME_MISMATCH',
        severity: 'high',
        label: 'For human review',
        message: `Applicant name '${appName}' does not match document name '${docName}'.`,
      });
    }
    if (appChassis && docChassis && appChassis !== docChassis) {
      flags.push({
        code: 'CHASSIS_MISMATCH',
        severity: 'high',
        label: 'For human review',
        message: `Application chassis '${appChassis}' differs from document chassis '${docChassis}'.`,
      });
    }
    if (appAmt > 0 && docAmt > 0 && Math.abs(appAmt - docAmt) / Math.max(1, docAmt) > 0.15) {
      flags.push({
        code: 'AMOUNT_DISCREPANCY',
        severity: 'medium',
        label: 'For human review',
        message: `Declared amount (${Math.round(appAmt).toLocaleString('en-US')}) deviates >15% from document amount (${Math.round(docAmt).toLocaleString('en-US')}).`,
      });
    }

    const checkChassis = docChassis || appChassis;
    if (checkChassis) {
      const dupCount = await db
        .collection('listings')
        .countDocuments({ chassisNo: checkChassis, status: { $ne: 'rejected' } });
      if (dupCount > 1) {
        flags.push({
          code: 'DUPLICATE_CHASSIS_LISTING',
          severity: 'high',
          label: 'For human review',
          message: `Chassis ${checkChassis} appears in ${dupCount} active marketplace listings.`,
        });
      }
    }

    const now = utcNow();
    const record: Record<string, any> = {
      documentId: sanitize(body.documentId, 80) || `CHK-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      ownerId: user.id,
      targetType: 'cross_check',
      extracted: {
        applicationName: appName,
        documentName: docName,
        applicationChassis: appChassis,
        documentChassis: docChassis,
        applicationAmount: appAmt,
        documentAmount: docAmt,
      },
      flags,
      reviewStatus: flags.length > 0 ? 'pending' : 'confirmed',
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('aiFlags').insertOne(record);
    record._id = ins.insertedId;

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'ai.cross_check',
      targetId: ins.insertedId.toHexString(),
      targetType: 'aiFlag',
      details: { flagsCount: flags.length },
    });
    return jsonResponse({ item: record }, 201);
  });
