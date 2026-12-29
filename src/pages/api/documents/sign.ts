import type { APIRoute } from 'astro';
import crypto from 'node:crypto';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireAuth, writeAuditLog } from '../../../lib/auth';
import { getDb } from '../../../lib/mongodb';
import { formatIso, utcNow } from '../../../lib/serializers';
import { clampNumber, sanitize } from '../../../lib/validation';

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);

    if (!body.consent) {
      throw new AppError(400, 'Explicit user consent is required before uploading sensitive documents');
    }

    const fileName = sanitize(body.fileName, 160) || 'document.pdf';
    const docType = sanitize(body.docType, 60) || 'supporting_document';
    const retentionDays = Math.trunc(clampNumber(body.retentionDays ?? 14, 1, 30, 14));

    const now = utcNow();
    const expiresAt = new Date(now.getTime() + retentionDays * 86_400_000);
    const token = crypto.randomBytes(16).toString('hex');
    const signedUrl = sanitize(body.fileUrl, 500) || `/uploads/signed/${token}/${fileName}`;

    const doc: Record<string, any> = {
      ownerId: user.id,
      applicationId: sanitize(body.applicationId, 60) || null,
      fileName,
      docType,
      consentGiven: true,
      consentAt: now,
      retentionDays,
      signedUploadUrl: signedUrl,
      expiresAt,
      createdAt: now,
    };

    const ins = await db.collection('documents').insertOne(doc);
    doc._id = ins.insertedId;

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'document.sign',
      targetId: ins.insertedId.toHexString(),
      targetType: 'document',
      details: { docType, retentionDays },
    });

    return jsonResponse(
      {
        document: doc,
        signedUploadUrl: signedUrl,
        expiresAt: formatIso(expiresAt),
        notice: `Document consent recorded. Automatically scheduled for TTL expiry in ${retentionDays} days.`,
      },
      201
    );
  });
