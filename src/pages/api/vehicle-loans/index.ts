import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireAuth, writeAuditLog } from '../../../lib/auth';
import { randomHexUpper, VEHICLE_LOAN_STATUSES } from '../../../lib/domain/finance-helpers';
import { dispatchNotification } from '../../../lib/domain/notifications';
import { validateAttachmentList } from '../../../lib/file-validation';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { clampNumber, sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ request, url }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);

    const filt: Record<string, any> =
      user.role === 'admin' || user.role === 'provider' ? {} : { ownerId: user.id };
    const status = url.searchParams.get('status');
    if (status) {
      filt.status = sanitize(status, 40);
    }

    const pageNum = Math.trunc(clampNumber(url.searchParams.get('page') ?? 1, 1, 500, 1));
    const limitNum = Math.trunc(clampNumber(url.searchParams.get('limit') ?? 20, 1, 100, 20));
    const total = await db.collection('vehicleLoanApplications').countDocuments(filt);
    const items = await db
      .collection('vehicleLoanApplications')
      .find(filt)
      .sort({ createdAt: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum)
      .toArray();

    return jsonResponse({
      statuses: VEHICLE_LOAN_STATUSES,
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

    const vid = toObjectId(body.vehicleId);
    const vehicle = vid ? await db.collection('vehicles').findOne({ _id: vid }) : null;

    const valDocs = validateAttachmentList(body.documents);
    if (!valDocs.ok) {
      throw new AppError(400, valDocs.error);
    }

    const now = utcNow();
    const refCode = `VL-${now.getUTCFullYear()}-${randomHexUpper(3)}`;
    const initStatus = body.saveAsDraft ? 'Draft' : 'Submitted';

    const doc: Record<string, any> = {
      referenceCode: refCode,
      ownerId: user.id,
      ownerName: user.name || '',
      ownerEmail: user.email || '',
      ownerPhone: sanitize(body.phone, 30) || user.phone || '',
      vehicleId: vehicle ? vehicle._id.toHexString() : null,
      registrationNumber:
        sanitize(body.registrationNumber, 60) || (vehicle?.registrationNumber ?? ''),
      chassisNo: sanitize(body.chassisNo, 80) || (vehicle?.chassisNo ?? ''),
      make: sanitize(body.make, 60) || (vehicle?.make ?? ''),
      model: sanitize(body.model, 80) || (vehicle?.model ?? ''),
      year: Math.trunc(clampNumber(body.year ?? vehicle?.year ?? 2020, 1985, 2030, 2020)),
      requestedAmount: Math.round(clampNumber(body.requestedAmount, 50_000, 50_000_000, 500_000)),
      tenureMonths: Math.trunc(clampNumber(body.tenureMonths ?? 36, 6, 84, 36)),
      loanPurpose: sanitize(body.loanPurpose, 400),
      declaredOwnerName: sanitize(body.declaredOwnerName, 120) || user.name || '',
      declaredNidNumber: sanitize(body.declaredNidNumber, 40),
      declaredEstimatedValueBdt: Math.round(
        clampNumber(body.declaredEstimatedValueBdt, 100_000, 200_000_000, 2_000_000)
      ),
      encumbranceChecklist: body.encumbranceChecklist || {},
      lenderName: sanitize(body.lenderName, 120) || 'MotoSheba Partner Lender',
      documents: valDocs.documents,
      applicantInfoStatus: 'unverified',
      ownershipVerified: false,
      status: initStatus,
      timeline: [
        {
          status: initStatus,
          note: `Vehicle loan application created (${initStatus})`,
          by: user.id,
          at: now,
        },
      ],
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('vehicleLoanApplications').insertOne(doc);
    doc._id = ins.insertedId;

    await db.collection('vehicleOwnershipVerifications').insertOne({
      loanApplicationId: ins.insertedId.toHexString(),
      ownershipVerified: false,
      brtaRegistryChecked: false,
      nidMatched: false,
      encumbranceVerifiedClear: false,
      independentValuationBdt: null,
      valuationSource: null,
      verifierNotes: '',
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    });

    if (initStatus === 'Submitted') {
      await dispatchNotification(db, {
        eventKey: 'vehicle_loan.status_changed',
        eventId: `${refCode}:Submitted`,
        userId: user.id,
        phone: doc.ownerPhone,
        email: doc.ownerEmail,
        data: {
          applicantName: doc.ownerName,
          referenceCode: refCode,
          status: 'Submitted',
          note: 'Submitted for independent ownership verification.',
        },
      });
    }

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'vehicle_loan.create',
      targetId: ins.insertedId.toHexString(),
      targetType: 'vehicleLoanApplication',
    });

    return jsonResponse({ item: doc }, 201);
  });
