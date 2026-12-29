import type { APIRoute } from 'astro';
import crypto from 'node:crypto';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireAuth, writeAuditLog } from '../../../lib/auth';
import { extractScannedDocument, parseVehicleDocument } from '../../../lib/domain/document-parser';
import { getDb } from '../../../lib/mongodb';
import { utcNow } from '../../../lib/serializers';
import { sanitize } from '../../../lib/validation';

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);
    const now = utcNow();

    let record: Record<string, any>;
    if ('documentType' in body || 'ocrText' in body) {
      const parsed = extractScannedDocument(body);
      const docId = sanitize(body.documentId, 80) || `DOC-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      record = {
        documentId: docId,
        ownerId: user.id,
        targetType: 'document',
        documentType: parsed.documentType,
        source: parsed.source,
        extracted: parsed.extracted,
        flags: parsed.flags,
        reviewStatus: 'pending',
        createdAt: now,
        updatedAt: now,
      };
    } else {
      const rawText = String(body.documentText || '').trim();
      if (!rawText) throw new AppError(400, 'documentText or ocrText is required');
      const parsed = parseVehicleDocument('registration_certificate', rawText);
      const docId = sanitize(body.documentId, 80) || `DOC-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      record = {
        documentId: docId,
        ownerId: user.id,
        targetType: 'document',
        documentType: 'pasted_text',
        source: 'manual_paste',
        extracted: parsed.extracted,
        flags: parsed.flags,
        reviewStatus: 'pending',
        createdAt: now,
        updatedAt: now,
      };
    }

    const ins = await db.collection('aiFlags').insertOne(record);
    record._id = ins.insertedId;

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'ai.extract',
      targetId: ins.insertedId.toHexString(),
      targetType: 'aiFlag',
      details: { flagsCount: record.flags.length },
    });
    return jsonResponse({ item: record }, 201);
  });
