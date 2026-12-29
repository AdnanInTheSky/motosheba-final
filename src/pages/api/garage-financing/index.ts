import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireRoles, writeAuditLog } from '../../../lib/auth';
import {
  computeGarageEvidence,
  GARAGE_FINANCING_STATUSES,
  randomHexUpper,
} from '../../../lib/domain/finance-helpers';
import { dispatchNotification } from '../../../lib/domain/notifications';
import { validateAttachmentList } from '../../../lib/file-validation';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { clampNumber, sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ request, url }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['garage', 'provider', 'admin']);

    const filt: Record<string, any> =
      user.role === 'admin' || user.role === 'provider' ? {} : { applicantId: user.id };
    const status = url.searchParams.get('status');
    if (status) {
      filt.status = sanitize(status, 40);
    }

    const pageNum = Math.trunc(clampNumber(url.searchParams.get('page') ?? 1, 1, 500, 1));
    const limitNum = Math.trunc(clampNumber(url.searchParams.get('limit') ?? 20, 1, 100, 20));
    const total = await db.collection('garageFinancingApplications').countDocuments(filt);
    const items = await db
      .collection('garageFinancingApplications')
      .find(filt)
      .sort({ createdAt: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum)
      .toArray();

    return jsonResponse({
      statuses: GARAGE_FINANCING_STATUSES,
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
    const user = await requireRoles(request, db, ['garage', 'admin']);
    const body = await readJsonBody(request);

    const gidOid = toObjectId(body.garageId);
    const garage = gidOid
      ? await db.collection('garages').findOne({ _id: gidOid })
      : await db.collection('garages').findOne({ ownerId: user.id });

    if (!garage) {
      throw new AppError(404, 'Garage profile not found');
    }
    if (user.role === 'garage' && garage.ownerId !== user.id) {
      throw new AppError(403, 'Forbidden');
    }

    const valDocs = validateAttachmentList(body.documents);
    if (!valDocs.ok) {
      throw new AppError(400, valDocs.error);
    }

    const evidence = await computeGarageEvidence(db, garage._id.toHexString());
    const now = utcNow();
    const refCode = `GF-${now.getUTCFullYear()}-${randomHexUpper(3)}`;
    const initStatus = body.saveAsDraft ? 'Draft' : 'Submitted';

    const doc: Record<string, any> = {
      referenceCode: refCode,
      garageId: garage._id.toHexString(),
      garageName: garage.name || '',
      applicantId: user.id,
      applicantName: user.name || '',
      applicantEmail: user.email || '',
      applicantPhone: user.phone || '',
      financingType: sanitize(body.financingType, 40) || 'equipment_financing',
      requestedAmount: Math.round(clampNumber(body.requestedAmount, 50_000, 50_000_000, 500_000)),
      tenureMonths: Math.trunc(clampNumber(body.tenureMonths ?? 24, 6, 84, 24)),
      purpose: sanitize(body.purpose, 500),
      tradeLicenseNo: sanitize(body.tradeLicenseNo, 80),
      tinNumber: sanitize(body.tinNumber, 60),
      yearsInOperation: Math.trunc(clampNumber(body.yearsInOperation ?? 2, 0, 100, 2)),
      monthlyRevenueDeclaredBdt: Math.round(
        clampNumber(body.monthlyRevenueDeclaredBdt, 0, 100_000_000, 0)
      ),
      employeeCount: Math.trunc(clampNumber(body.employeeCount ?? 5, 1, 1000, 5)),
      bankAccountTitle: sanitize(body.bankAccountTitle, 140),
      platformEvidence: evidence,
      status: initStatus,
      timeline: [
        {
          status: initStatus,
          note: `Application created (${initStatus})`,
          by: user.id,
          at: now,
        },
      ],
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('garageFinancingApplications').insertOne(doc);
    doc._id = ins.insertedId;

    for (const d of valDocs.documents) {
      await db.collection('financingDocuments').insertOne({
        ...d,
        applicationId: ins.insertedId.toHexString(),
        createdAt: now,
      });
    }

    if (initStatus === 'Submitted') {
      await dispatchNotification(db, {
        eventKey: 'garage_financing.status_changed',
        eventId: `${refCode}:Submitted`,
        userId: user.id,
        phone: user.phone,
        email: user.email,
        data: {
          applicantName: user.name || '',
          referenceCode: refCode,
          status: 'Submitted',
          note: 'Your garage financing application has been received.',
        },
      });
    }

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'garage_financing.create',
      targetId: ins.insertedId.toHexString(),
      targetType: 'garageFinancingApplication',
    });

    return jsonResponse({ item: doc }, 201);
  });
