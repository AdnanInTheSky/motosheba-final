import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireRoles, writeAuditLog } from '../../../lib/auth';
import { GARAGE_FINANCING_STATUSES } from '../../../lib/domain/finance-helpers';
import { dispatchNotification } from '../../../lib/domain/notifications';
import { validateAttachment } from '../../../lib/file-validation';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ params, request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['garage', 'provider', 'admin']);

    const oid = toObjectId(params.id);
    if (!oid) {
      throw new AppError(400, 'Invalid application ID');
    }

    const item = await db.collection('garageFinancingApplications').findOne({ _id: oid });
    if (!item) {
      throw new AppError(404, 'Application not found');
    }
    if (user.role === 'garage' && item.applicantId !== user.id) {
      throw new AppError(403, 'Forbidden');
    }

    const docs = await db
      .collection('financingDocuments')
      .find({ applicationId: oid.toHexString() })
      .sort({ createdAt: -1 })
      .limit(50)
      .toArray();

    return jsonResponse({ item, documents: docs, statuses: GARAGE_FINANCING_STATUSES });
  });

export const PATCH: APIRoute = async ({ params, request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['garage', 'provider', 'admin']);
    const body = await readJsonBody(request);

    const oid = toObjectId(params.id);
    if (!oid) {
      throw new AppError(400, 'Invalid application ID');
    }

    const item = await db.collection('garageFinancingApplications').findOne({ _id: oid });
    if (!item) {
      throw new AppError(404, 'Application not found');
    }
    if (user.role === 'garage' && item.applicantId !== user.id) {
      throw new AppError(403, 'Forbidden');
    }

    const action = sanitize(body.action, 30);
    const now = utcNow();

    if (action === 'upload_document') {
      const val = validateAttachment(body.document);
      if (!val.ok) {
        throw new AppError(400, val.error);
      }
      await db.collection('financingDocuments').insertOne({
        ...val.document,
        applicationId: oid.toHexString(),
        createdAt: now,
      });
      const docs = await db
        .collection('financingDocuments')
        .find({ applicationId: oid.toHexString() })
        .sort({ createdAt: -1 })
        .limit(50)
        .toArray();
      return jsonResponse({ item, documents: docs });
    }

    if (action === 'verify_document') {
      if (user.role !== 'admin' && user.role !== 'provider') {
        throw new AppError(403, 'Only provider or admin can verify documents');
      }
      const docOid = toObjectId(body.documentId);
      const verStatus = sanitize(body.verificationStatus, 30);
      if (!docOid || !['verified', 'rejected', 'pending_verification'].includes(verStatus)) {
        throw new AppError(400, 'Valid documentId and verificationStatus are required');
      }
      await db.collection('financingDocuments').updateOne(
        { _id: docOid, applicationId: oid.toHexString() },
        {
          $set: {
            verificationStatus: verStatus,
            verifiedBy: user.id,
            verifiedAt: now,
            remarks: sanitize(body.remarks, 300),
          },
        }
      );
      const docs = await db
        .collection('financingDocuments')
        .find({ applicationId: oid.toHexString() })
        .sort({ createdAt: -1 })
        .limit(50)
        .toArray();
      return jsonResponse({ item, documents: docs });
    }

    if (action === 'submit') {
      await db.collection('garageFinancingApplications').updateOne(
        { _id: oid },
        {
          $set: { status: 'Submitted', updatedAt: now },
          $push: {
            timeline: {
              status: 'Submitted',
              note: 'Submitted by garage',
              by: user.id,
              at: now,
            },
          } as any,
        }
      );
    } else if (action === 'review_status') {
      if (user.role !== 'admin' && user.role !== 'provider') {
        throw new AppError(403, 'Only provider or admin can review financing status');
      }
      const newStatus = sanitize(body.status, 40);
      if (!(GARAGE_FINANCING_STATUSES as readonly string[]).includes(newStatus)) {
        throw new AppError(400, 'Invalid financing status');
      }
      const note = sanitize(body.remarks || body.note, 500) || `Status moved to ${newStatus}`;
      await db.collection('garageFinancingApplications').updateOne(
        { _id: oid },
        {
          $set: { status: newStatus, updatedAt: now },
          $push: {
            timeline: { status: newStatus, note, by: user.id, at: now },
          } as any,
        }
      );
      await dispatchNotification(db, {
        eventKey: 'garage_financing.status_changed',
        eventId: `${item.referenceCode}:${newStatus}:${Math.floor(now.getTime() / 1000)}`,
        userId: item.applicantId,
        phone: item.applicantPhone,
        email: item.applicantEmail,
        data: {
          applicantName: item.applicantName || '',
          referenceCode: item.referenceCode,
          status: newStatus,
          note,
        },
      });
    } else {
      throw new AppError(400, 'Unsupported action');
    }

    const updated = await db.collection('garageFinancingApplications').findOne({ _id: oid });
    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: `garage_financing.${action}`,
      targetId: oid.toHexString(),
      targetType: 'garageFinancingApplication',
    });

    return jsonResponse({ item: updated });
  });
