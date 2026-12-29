// src/lib/domain/finance-helpers.ts — Shared helpers for matcher, garage financing, and vehicle loans
import { randomBytes } from 'node:crypto';
import type { Db } from 'mongodb';
import { utcNow } from '../serializers';
import { SAMPLE_FINANCING_PRODUCTS, SAMPLE_INSURANCE_POLICIES } from './matcher-engine';

export const GARAGE_FINANCING_STATUSES = [
  'Draft',
  'Submitted',
  'Under Review',
  'Documents Requested',
  'Approved',
  'Disbursed',
  'Rejected',
] as const;

export const VEHICLE_LOAN_STATUSES = [
  'Draft',
  'Submitted',
  'Ownership Verification',
  'Underwriting',
  'Approved',
  'Disbursed',
  'Rejected',
] as const;

export function randomHexUpper(bytes = 3): string {
  return randomBytes(bytes).toString('hex').toUpperCase();
}

export async function ensureMatcherSeeds(db: Db): Promise<void> {
  if ((await db.collection('financingProducts').countDocuments({})) === 0) {
    const now = utcNow();
    for (const p of SAMPLE_FINANCING_PRODUCTS) {
      await db.collection('financingProducts').updateOne(
        { code: p.code },
        { $setOnInsert: { ...p, createdAt: now, updatedAt: now } },
        { upsert: true }
      );
    }
  }
  if ((await db.collection('insurancePolicies').countDocuments({})) === 0) {
    const now = utcNow();
    for (const pol of SAMPLE_INSURANCE_POLICIES) {
      await db.collection('insurancePolicies').updateOne(
        { code: pol.code },
        { $setOnInsert: { ...pol, createdAt: now, updatedAt: now } },
        { upsert: true }
      );
    }
  }
}

export async function computeGarageEvidence(db: Db, garageId: string) {
  const gidStr = String(garageId);
  const [totalOrders, completedOrders, invoices, bookingsCount, verifiedRecords] = await Promise.all([
    db.collection('repairOrders').countDocuments({ garageId: gidStr }),
    db.collection('repairOrders').countDocuments({
      garageId: gidStr,
      status: { $in: ['Delivered', 'Ready for Pickup'] },
    }),
    db.collection('invoices').find({ garageId: gidStr }).limit(500).toArray(),
    db.collection('bookings').countDocuments({ garageId: gidStr }),
    db.collection('serviceRecords').countDocuments({
      garageId: gidStr,
      provenanceStatus: 'verified',
    }),
  ]);

  const paidInvoices = invoices.filter((i) => i.paymentStatus === 'paid');
  const verifiedRevenue = paidInvoices.reduce(
    (sum, i) => sum + Math.round(Number(i.grandTotal ?? i.totalAmount ?? 0)),
    0
  );

  return {
    totalRepairOrders: totalOrders,
    completedRepairOrders: completedOrders,
    totalInvoices: invoices.length,
    paidInvoicesCount: paidInvoices.length,
    verifiedPlatformRevenueBdt: verifiedRevenue,
    legacyBookingsCount: bookingsCount,
    verifiedServiceRecordsCount: verifiedRecords,
    evidenceSource: 'motosheba_platform_ledger',
  };
}

export function buildLenderHandoff(
  loan: Record<string, any>,
  ver: Record<string, any> | null | undefined
) {
  const v = ver || {};
  return {
    referenceCode: loan.referenceCode ?? null,
    status: loan.status ?? null,
    applicantSubmitted: {
      declaredOwnerName: loan.declaredOwnerName ?? null,
      declaredNidNumber: loan.declaredNidNumber ?? null,
      declaredEstimatedValueBdt: loan.declaredEstimatedValueBdt ?? null,
      requestedAmount: loan.requestedAmount ?? null,
      encumbranceChecklist: loan.encumbranceChecklist ?? null,
      verificationState: 'unverified',
    },
    independentlyVerified: {
      ownershipVerified: Boolean(v.ownershipVerified ?? false),
      brtaRegistryChecked: Boolean(v.brtaRegistryChecked ?? false),
      nidMatched: Boolean(v.nidMatched ?? false),
      encumbranceVerifiedClear: Boolean(v.encumbranceVerifiedClear ?? false),
      independentValuationBdt: v.independentValuationBdt ?? null,
      valuationSource: v.valuationSource ?? null,
      verifierNotes: v.verifierNotes ?? null,
      verifiedBy: v.verifiedBy ?? null,
      verifiedAt: v.verifiedAt ?? null,
    },
  };
}
