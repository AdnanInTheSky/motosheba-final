import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireAuth, writeAuditLog } from '../../../lib/auth';
import { buildLenderHandoff, VEHICLE_LOAN_STATUSES } from '../../../lib/domain/finance-helpers';
import { dispatchNotification } from '../../../lib/domain/notifications';
import { validateAttachment } from '../../../lib/file-validation';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { clampNumber, sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ params, request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);

    const oid = toObjectId(params.id);
    if (!oid) {
      throw new AppError(400, 'Invalid loan application ID');
    }

    const loan = await db.collection('vehicleLoanApplications').findOne({ _id: oid });
    if (!loan) {
      throw new AppError(404, 'Loan application not found');
    }
    if (loan.ownerId !== user.id && user.role !== 'admin' && user.role !== 'provider') {
      throw new AppError(403, 'Forbidden');
    }

    const ver = await db
      .collection('vehicleOwnershipVerifications')
      .findOne({ loanApplicationId: oid.toHexString() });

    return jsonResponse({
      item: loan,
      ownershipVerification: ver,
      lenderHandoffSummary: buildLenderHandoff(loan, ver),
      statuses: VEHICLE_LOAN_STATUSES,
    });
  });

export const PATCH: APIRoute = async ({ params, request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);

    const oid = toObjectId(params.id);
    if (!oid) {
      throw new AppError(400, 'Invalid loan application ID');
    }

    const loan = await db.collection('vehicleLoanApplications').findOne({ _id: oid });
    if (!loan) {
      throw new AppError(404, 'Loan application not found');
    }
    if (loan.ownerId !== user.id && user.role !== 'admin' && user.role !== 'provider') {
      throw new AppError(403, 'Forbidden');
    }

    const action = sanitize(body.action, 30);
    const now = utcNow();

    if (action === 'upload_document') {
      const val = validateAttachment(body.document);
      if (!val.ok) {
        throw new AppError(400, val.error);
      }
      await db.collection('vehicleLoanApplications').updateOne(
        { _id: oid },
        {
          $push: { documents: val.document } as any,
          $set: { updatedAt: now },
        }
      );
      const updated = await db.collection('vehicleLoanApplications').findOne({ _id: oid });
      return jsonResponse({ item: updated });
    }

    if (action === 'submit') {
      await db.collection('vehicleLoanApplications').updateOne(
        { _id: oid },
        {
          $set: { status: 'Submitted', updatedAt: now },
          $push: {
            timeline: {
              status: 'Submitted',
              note: 'Submitted by applicant',
              by: user.id,
              at: now,
            },
          } as any,
        }
      );
      const updated = await db.collection('vehicleLoanApplications').findOne({ _id: oid });
      return jsonResponse({ item: updated });
    }

    if (action === 'verify_ownership') {
      if (user.role !== 'admin' && user.role !== 'provider') {
        throw new AppError(403, 'Only lender/provider or admin can verify ownership');
      }
      const brtaOk = Boolean(body.brtaRegistryChecked);
      const nidOk = Boolean(body.nidMatched);
      const encOk = Boolean(body.encumbranceVerifiedClear);
      const isVerified = brtaOk && nidOk && encOk;
      const isVerifiedStr = isVerified ? 'True' : 'False';

      const verUpdates = {
        brtaRegistryChecked: brtaOk,
        nidMatched: nidOk,
        encumbranceVerifiedClear: encOk,
        ownershipVerified: isVerified,
        independentValuationBdt:
          body.independentValuationBdt !== null && body.independentValuationBdt !== undefined
            ? Math.round(clampNumber(body.independentValuationBdt, 0, 200_000_000, 0))
            : null,
        valuationSource: sanitize(body.valuationSource, 120),
        verifierNotes: sanitize(body.verifierNotes, 500),
        status: sanitize(body.status, 30) || (isVerified ? 'verified' : 'pending'),
        verifiedBy: user.id,
        verifiedAt: isVerified ? now : null,
        updatedAt: now,
      };

      await db.collection('vehicleOwnershipVerifications').updateOne(
        { loanApplicationId: oid.toHexString() },
        { $set: verUpdates },
        { upsert: true }
      );

      await db.collection('vehicleLoanApplications').updateOne(
        { _id: oid },
        {
          $set: { ownershipVerified: isVerified, updatedAt: now },
          $push: {
            timeline: {
              status: loan.status,
              note: `Ownership verification updated (verified=${isVerifiedStr})`,
              by: user.id,
              at: now,
            },
          } as any,
        }
      );

      const updated = await db.collection('vehicleLoanApplications').findOne({ _id: oid });
      const ver = await db
        .collection('vehicleOwnershipVerifications')
        .findOne({ loanApplicationId: oid.toHexString() });

      await writeAuditLog(db, {
        actorId: user.id,
        actorRole: user.role,
        action: 'vehicle_loan.verify_ownership',
        targetId: oid.toHexString(),
        targetType: 'vehicleLoanApplication',
        details: { ownershipVerified: isVerified },
      });

      return jsonResponse({
        item: updated,
        ownershipVerification: ver,
        lenderHandoffSummary: buildLenderHandoff(updated || loan, ver),
      });
    }

    if (action === 'review_status') {
      if (user.role !== 'admin' && user.role !== 'provider') {
        throw new AppError(403, 'Only lender/provider or admin can update loan status');
      }
      const newStatus = sanitize(body.status, 40);
      if (!(VEHICLE_LOAN_STATUSES as readonly string[]).includes(newStatus)) {
        throw new AppError(400, 'Invalid loan status');
      }

      const ver = await db
        .collection('vehicleOwnershipVerifications')
        .findOne({ loanApplicationId: oid.toHexString() });

      if ((newStatus === 'Approved' || newStatus === 'Disbursed') && !(ver && ver.ownershipVerified)) {
        throw new AppError(
          400,
          'Cannot approve or disburse loan before independent ownership verification is completed'
        );
      }

      const remarks = sanitize(body.remarks || body.note, 500) || `Status moved to ${newStatus}`;
      await db.collection('vehicleLoanApplications').updateOne(
        { _id: oid },
        {
          $set: { status: newStatus, updatedAt: now },
          $push: {
            timeline: { status: newStatus, note: remarks, by: user.id, at: now },
          } as any,
        }
      );

      await dispatchNotification(db, {
        eventKey: 'vehicle_loan.status_changed',
        eventId: `${loan.referenceCode}:${newStatus}:${Math.floor(now.getTime() / 1000)}`,
        userId: loan.ownerId,
        phone: loan.ownerPhone,
        email: loan.ownerEmail,
        data: {
          applicantName: loan.ownerName || '',
          referenceCode: loan.referenceCode,
          status: newStatus,
          note: remarks,
        },
      });

      const updated = await db.collection('vehicleLoanApplications').findOne({ _id: oid });
      await writeAuditLog(db, {
        actorId: user.id,
        actorRole: user.role,
        action: 'vehicle_loan.review_status',
        targetId: oid.toHexString(),
        targetType: 'vehicleLoanApplication',
        details: { status: newStatus },
      });

      return jsonResponse({
        item: updated,
        lenderHandoffSummary: buildLenderHandoff(updated || loan, ver),
      });
    }

    throw new AppError(400, 'Unsupported action');
  });
