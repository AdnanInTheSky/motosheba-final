import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireAuth, writeAuditLog } from '../../../lib/auth';
import { randomHexUpper } from '../../../lib/domain/finance-helpers';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { calculateInsuranceQuote, clampNumber, sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ request, url }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);

    const filt: Record<string, any> =
      user.role === 'admin' || user.role === 'provider' ? {} : { customerId: user.id };
    const status = url.searchParams.get('status');
    if (status) {
      filt.status = sanitize(status, 30);
    }

    const pageNum = Math.trunc(clampNumber(url.searchParams.get('page') ?? 1, 1, 500, 1));
    const limitNum = Math.trunc(clampNumber(url.searchParams.get('limit') ?? 20, 1, 100, 20));
    const total = await db.collection('insuranceQuotes').countDocuments(filt);
    const items = await db
      .collection('insuranceQuotes')
      .find(filt)
      .sort({ createdAt: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum)
      .toArray();

    return jsonResponse({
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

    const vehicleLabel =
      sanitize(body.vehicleLabel, 160) ||
      (vehicle
        ? `${vehicle.year ?? ''} ${vehicle.make ?? ''} ${vehicle.model ?? ''}`.trim()
        : 'Registered Vehicle');
    const regNo =
      sanitize(body.registrationNumber, 60) || (vehicle ? vehicle.registrationNumber ?? '' : '');

    const calc = calculateInsuranceQuote(
      body.vehicleValue ?? 2_500_000,
      body.vehicleYear ?? (vehicle ? vehicle.year ?? 2021 : 2021),
      sanitize(body.coverageType, 30) || 'comprehensive',
      body.engineCc ?? 1500,
      body.claimFreeYears ?? 0
    );

    const now = utcNow();
    const baselineOffer = {
      quotationId: `QT-${randomHexUpper(3)}`,
      providerName: 'MotoSheba Baseline Underwriter',
      coverageType: calc.coverageType,
      annualPremiumBdt: calc.totalAnnualPremium,
      deductibleBdt: calc.coverageType === 'comprehensive' ? 5000 : 2500,
      notes: 'Auto-generated baseline offer',
      issuedAt: now,
    };

    const doc: Record<string, any> = {
      quoteRef: `INQ-${now.getUTCFullYear()}-${randomHexUpper(3)}`,
      customerId: user.id,
      customerName: user.name || '',
      customerEmail: user.email || '',
      customerPhone: sanitize(body.phone, 30) || user.phone || '',
      vehicleId: vehicle ? vehicle._id.toHexString() : null,
      vehicleLabel,
      registrationNumber: regNo,
      vehicleValue: calc.vehicleValue,
      vehicleYear: calc.vehicleYear,
      coverageType: calc.coverageType,
      engineCc: calc.engineCc,
      claimFreeYears: Math.trunc(clampNumber(body.claimFreeYears ?? 0, 0, 5, 0)),
      quotations: [baselineOffer],
      acceptedQuotationId: null,
      issuedPolicyNumber: null,
      status: 'quoted',
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('insuranceQuotes').insertOne(doc);
    doc._id = ins.insertedId;

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'insurance.quote_create',
      targetId: ins.insertedId.toHexString(),
      targetType: 'insuranceQuote',
    });

    return jsonResponse({ item: doc }, 201);
  });

export const PATCH: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);

    const qid = toObjectId(body.id || body.quoteId);
    const action = sanitize(body.action, 30);
    if (!qid) {
      throw new AppError(400, 'Valid quote id is required');
    }

    const quoteDoc = await db.collection('insuranceQuotes').findOne({ _id: qid });
    if (!quoteDoc) {
      throw new AppError(404, 'Insurance quote request not found');
    }

    const now = utcNow();

    if (action === 'add_quotation') {
      if (user.role !== 'admin' && user.role !== 'provider') {
        throw new AppError(403, 'Only insurance partner or admin can add quotations');
      }
      const offer = {
        quotationId: `QT-${randomHexUpper(3)}`,
        providerId: user.id,
        providerName: sanitize(body.providerName, 120) || user.name || 'Partner Insurer',
        coverageType: sanitize(body.coverageType, 30) || quoteDoc.coverageType || 'comprehensive',
        annualPremiumBdt: Math.round(clampNumber(body.annualPremiumBdt, 1000, 10_000_000, 25000)),
        deductibleBdt: Math.round(clampNumber(body.deductibleBdt, 0, 500_000, 5000)),
        notes: sanitize(body.notes, 400),
        issuedAt: now,
      };
      await db.collection('insuranceQuotes').updateOne(
        { _id: qid },
        {
          $push: { quotations: offer } as any,
          $set: { status: 'quoted', updatedAt: now },
        }
      );
      const updated = await db.collection('insuranceQuotes').findOne({ _id: qid });
      return jsonResponse({ item: updated });
    }

    if (action === 'accept_quotation') {
      if (quoteDoc.customerId !== user.id && user.role !== 'admin') {
        throw new AppError(403, 'Forbidden');
      }
      const targetQtId = sanitize(body.quotationId, 40);
      const quotations: Array<Record<string, any>> = Array.isArray(quoteDoc.quotations)
        ? quoteDoc.quotations
        : [];
      const chosen =
        quotations.find((q) => q.quotationId === targetQtId) ||
        (quotations.length > 0 ? quotations[quotations.length - 1] : null);
      if (!chosen) {
        throw new AppError(400, 'No quotation available to accept');
      }

      const policyNo = `POL-${now.getUTCFullYear()}-${randomHexUpper(3)}`;
      const renewalDate = new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);

      const policyDoc: Record<string, any> = {
        policyNumber: policyNo,
        holderId: quoteDoc.customerId,
        holderName: quoteDoc.customerName || '',
        holderPhone: quoteDoc.customerPhone || '',
        holderEmail: quoteDoc.customerEmail || '',
        vehicleId: quoteDoc.vehicleId ?? null,
        vehicleLabel: quoteDoc.vehicleLabel || '',
        registrationNumber: quoteDoc.registrationNumber || '',
        providerName: chosen.providerName || 'MotoSheba Partner',
        coverageType: chosen.coverageType || 'comprehensive',
        annualPremiumBdt: chosen.annualPremiumBdt ?? 0,
        deductibleBdt: chosen.deductibleBdt ?? 5000,
        startDate: now.toISOString().slice(0, 10),
        renewalDate,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      };

      const pIns = await db.collection('userInsurancePolicies').insertOne(policyDoc);
      policyDoc._id = pIns.insertedId;

      await db.collection('insuranceQuotes').updateOne(
        { _id: qid },
        {
          $set: {
            status: 'policy_issued',
            acceptedQuotationId: chosen.quotationId ?? null,
            issuedPolicyNumber: policyNo,
            updatedAt: now,
          },
        }
      );

      const updated = await db.collection('insuranceQuotes').findOne({ _id: qid });
      await writeAuditLog(db, {
        actorId: user.id,
        actorRole: user.role,
        action: 'insurance.policy_issue',
        targetId: policyNo,
        targetType: 'userInsurancePolicy',
      });

      return jsonResponse({ item: updated, policy: policyDoc });
    }

    throw new AppError(400, "Unsupported action (expected 'add_quotation' or 'accept_quotation')");
  });
