import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireAuth, writeAuditLog } from '../../../lib/auth';
import { randomHexUpper } from '../../../lib/domain/finance-helpers';
import { dispatchNotification } from '../../../lib/domain/notifications';
import { validateAttachment, validateAttachmentList } from '../../../lib/file-validation';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { clampNumber, sanitize } from '../../../lib/validation';

const CLAIM_STAGES = [
  'Submitted',
  'Under Review',
  'Surveyor Assigned',
  'Documents Requested',
  'Approved',
  'Settled',
  'Rejected',
] as const;

export const GET: APIRoute = async ({ request, url }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);

    const filt: Record<string, any> =
      user.role === 'admin' || user.role === 'provider' ? {} : { customerId: user.id };
    const status = url.searchParams.get('status');
    if (status) {
      filt.status = sanitize(status, 40);
    }

    const pageNum = Math.trunc(clampNumber(url.searchParams.get('page') ?? 1, 1, 500, 1));
    const limitNum = Math.trunc(clampNumber(url.searchParams.get('limit') ?? 20, 1, 100, 20));
    const total = await db.collection('insuranceClaims').countDocuments(filt);
    const items = await db
      .collection('insuranceClaims')
      .find(filt)
      .sort({ createdAt: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum)
      .toArray();

    return jsonResponse({
      stages: CLAIM_STAGES,
      items,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        pages: Math.max(1, Math.ceil(total / limitNum)),
      },
    });
  });

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);

    const desc = sanitize(body.incidentDescription, 1500);
    if (!desc) {
      throw new AppError(400, 'incidentDescription is required');
    }

    const valDocs = validateAttachmentList(body.documents);
    if (!valDocs.ok) {
      throw new AppError(400, valDocs.error);
    }

    const now = utcNow();
    const claimNo = `CLM-${now.getUTCFullYear()}-${randomHexUpper(3)}`;

    const doc: Record<string, any> = {
      claimNumber: claimNo,
      customerId: user.id,
      customerName: user.name || '',
      customerEmail: user.email || '',
      customerPhone: sanitize(body.phone, 30) || user.phone || '',
      vehicleId: sanitize(body.vehicleId, 60) || null,
      vehicleLabel: sanitize(body.vehicleLabel, 160),
      policyNumber: sanitize(body.policyNumber, 60),
      providerName: sanitize(body.providerName, 120) || 'MotoSheba Insurance Partner',
      incidentType: sanitize(body.incidentType, 60) || 'Collision',
      incidentDate: sanitize(body.incidentDate, 30) || now.toISOString().slice(0, 10),
      incidentLocation: sanitize(body.incidentLocation, 200),
      incidentDescription: desc,
      policeGdNumber: sanitize(body.policeGdNumber, 60),
      estimatedDamageBdt: Math.round(clampNumber(body.estimatedDamageBdt, 0, 50_000_000, 0)),
      approvedSettlementBdt: null,
      assignedGarageId: null,
      assignedGarageName: null,
      documents: valDocs.documents,
      status: 'Submitted',
      timeline: [{ status: 'Submitted', note: 'FNOL claim submitted', by: user.id, at: now }],
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('insuranceClaims').insertOne(doc);
    doc._id = ins.insertedId;

    await dispatchNotification(db, {
      eventKey: 'insurance.claim_status_changed',
      eventId: `${claimNo}:Submitted`,
      userId: user.id,
      phone: doc.customerPhone,
      email: doc.customerEmail,
      data: {
        customerName: doc.customerName,
        claimNumber: claimNo,
        status: 'Submitted',
        note: 'Your First Notice of Loss (FNOL) has been registered.',
      },
    });

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'insurance.claim_create',
      targetId: claimNo,
      targetType: 'insuranceClaim',
    });

    return jsonResponse({ item: doc }, 201);
  });

export const PATCH: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);

    const cid = toObjectId(body.id || body.claimId);
    const action = sanitize(body.action, 30);
    if (!cid) {
      throw new AppError(400, 'Valid claim id is required');
    }

    const claim = await db.collection('insuranceClaims').findOne({ _id: cid });
    if (!claim) {
      throw new AppError(404, 'Insurance claim not found');
    }

    const now = utcNow();

    if (action === 'upload_document') {
      if (claim.customerId !== user.id && user.role !== 'admin' && user.role !== 'provider') {
        throw new AppError(403, 'Forbidden');
      }
      const val = validateAttachment(body.document);
      if (!val.ok) {
        throw new AppError(400, val.error);
      }
      await db.collection('insuranceClaims').updateOne(
        { _id: cid },
        {
          $push: { documents: val.document } as any,
          $set: { updatedAt: now },
        }
      );
    } else if (action === 'update_status') {
      if (user.role !== 'admin' && user.role !== 'provider') {
        throw new AppError(403, 'Only insurance partner or admin can update claim status');
      }
      const newStatus = sanitize(body.status, 40);
      if (!(CLAIM_STAGES as readonly string[]).includes(newStatus)) {
        throw new AppError(400, `Invalid claim stage. Allowed: ${CLAIM_STAGES.join(', ')}`);
      }
      const remarks = sanitize(body.remarks || body.note, 500) || `Status moved to ${newStatus}`;
      const updates: Record<string, any> = { status: newStatus, updatedAt: now };
      if (body.approvedSettlementBdt !== null && body.approvedSettlementBdt !== undefined) {
        updates.approvedSettlementBdt = Math.round(
          clampNumber(body.approvedSettlementBdt, 0, 50_000_000, 0)
        );
      }
      if (body.assignedGarageId) {
        updates.assignedGarageId = sanitize(body.assignedGarageId, 60);
        updates.assignedGarageName = sanitize(body.assignedGarageName, 120);
      }

      await db.collection('insuranceClaims').updateOne(
        { _id: cid },
        {
          $set: updates,
          $push: {
            timeline: { status: newStatus, note: remarks, by: user.id, at: now },
          } as any,
        }
      );

      await dispatchNotification(db, {
        eventKey: 'insurance.claim_status_changed',
        eventId: `${claim.claimNumber}:${newStatus}:${Math.floor(now.getTime() / 1000)}`,
        userId: claim.customerId,
        phone: claim.customerPhone,
        email: claim.customerEmail,
        data: {
          customerName: claim.customerName || 'Policyholder',
          claimNumber: claim.claimNumber,
          status: newStatus,
          note: remarks,
        },
      });
    } else {
      throw new AppError(400, 'Unsupported action');
    }

    const updated = await db.collection('insuranceClaims').findOne({ _id: cid });
    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: `insurance.claim_${action}`,
      targetId: cid.toHexString(),
      targetType: 'insuranceClaim',
    });

    return jsonResponse({ item: updated });
  });
