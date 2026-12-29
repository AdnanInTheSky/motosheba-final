// src/lib/domain/b2b-credit.ts — B2B wholesale parts trade credit scoring & garage account recomputation
import type { Db } from 'mongodb';
import { toObjectId, utcNow } from '../serializers';

export function evaluateCreditMetrics(params: {
  kycVerified?: boolean;
  tenureDays?: number;
  paidInvoices30d?: number;
  volume30d?: number;
  volume90d?: number;
  totalCreditPos?: number;
  onTimeRepayments?: number;
  overdueCount?: number;
  openComplaints?: number;
  currentStatus?: string;
}) {
  const {
    kycVerified = false,
    tenureDays = 0,
    paidInvoices30d = 0,
    volume30d = 0,
    volume90d = 0,
    totalCreditPos = 0,
    onTimeRepayments = 0,
    overdueCount = 0,
    openComplaints = 0,
    currentStatus = 'locked',
  } = params;

  let repaymentPts: number;
  if (totalCreditPos === 0) {
    repaymentPts = overdueCount > 0 ? 0 : 20;
  } else {
    const ratio = Math.min(1, onTimeRepayments / Math.max(1, totalCreditPos));
    repaymentPts = Math.max(0, Math.round(ratio * 40) - overdueCount * 12);
  }

  const volPts = Math.min(25, Math.round((volume30d / 500_000) * 25));
  const avgMonthly90 = volume90d > 0 ? volume90d / 3 : 0;
  const consistencyRatio = avgMonthly90 > 0 ? Math.min(1, volume30d / avgMonthly90) : volume30d > 0 ? 0.6 : 0;
  const consistencyPts = Math.round(consistencyRatio * 10);
  const volumeConsistencyPts = Math.min(35, volPts + consistencyPts);

  const kycTenurePts = (kycVerified ? 10 : 0) + Math.min(5, Math.max(0, Math.floor(tenureDays / 30)));
  const disputePts = openComplaints === 0 ? 10 : Math.max(0, 10 - openComplaints * 4);

  const creditScore = Math.max(0, Math.min(100, repaymentPts + volumeConsistencyPts + kycTenurePts + disputePts));
  const riskGrade = creditScore >= 80 ? 'A' : creditScore >= 65 ? 'B' : creditScore >= 45 ? 'C' : 'D';

  const starterOk = kycVerified && paidInvoices30d >= 15 && volume30d >= 75_000 && openComplaints === 0;
  const growthOk = starterOk && onTimeRepayments >= 3 && volume30d >= 200_000 && overdueCount === 0;
  const proOk = growthOk && onTimeRepayments >= 6 && volume30d >= 500_000 && overdueCount === 0;

  let tier = 'locked';
  let creditLimit = 0;
  let termDays = 0;
  if (proOk) {
    tier = 'pro';
    creditLimit = Math.min(200_000, Math.round(volume30d * 0.3));
    termDays = 21;
  } else if (growthOk) {
    tier = 'growth';
    creditLimit = Math.min(75_000, Math.round(volume30d * 0.25));
    termDays = 14;
  } else if (starterOk) {
    tier = 'starter';
    creditLimit = Math.min(25_000, Math.round(volume30d * 0.2));
    termDays = 14;
  }

  let status = 'locked';
  if (overdueCount > 0) status = 'frozen_overdue';
  else if (currentStatus === 'suspended') status = 'suspended';
  else if (tier !== 'locked') status = 'active';

  return {
    creditScore,
    riskGrade,
    tier,
    creditLimitBdt: creditLimit,
    termDays,
    status,
    breakdown: {
      repayment: repaymentPts,
      volumeConsistency: volumeConsistencyPts,
      kycTenure: kycTenurePts,
      disputes: disputePts,
    },
  };
}

export async function recomputeGarageCredit(db: Db, garageId: string) {
  const gidStr = String(garageId);
  const gidOid = toObjectId(gidStr);
  const [garage, existing] = await Promise.all([
    gidOid ? db.collection('garages').findOne({ _id: gidOid }) : Promise.resolve(null),
    db.collection('garageCreditAccounts').findOne({ garageId: gidStr }),
  ]);

  const now = utcNow();
  const since30d = new Date(now.getTime() - 30 * 86_400_000);
  const since90d = new Date(now.getTime() - 90 * 86_400_000);

  const [invoices90d, creditPos, openComplaints] = await Promise.all([
    db
      .collection('invoices')
      .find({ garageId: gidStr, paymentStatus: 'paid', createdAt: { $gte: since90d } })
      .limit(500)
      .toArray(),
    db
      .collection('partsPurchaseOrders')
      .find({ garageId: gidStr, paymentMode: 'trade_credit', status: { $ne: 'cancelled' } })
      .limit(500)
      .toArray(),
    db.collection('complaints').countDocuments({ garageId: gidStr, status: 'open' }),
  ]);

  let paidInvoices30d = 0;
  let volume30d = 0;
  let volume90d = 0;
  for (const inv of invoices90d) {
    const amt = Number(inv.grandTotal ?? inv.totalAmount ?? 0);
    volume90d += amt;
    if (inv.createdAt && new Date(inv.createdAt) >= since30d) {
      paidInvoices30d += 1;
      volume30d += amt;
    }
  }

  let onTimeRepayments = 0;
  let overdueCount = 0;
  let usedCredit = 0;
  for (const po of creditPos) {
    const pStatus = po.paymentStatus;
    const amt = Number(po.totalAmount ?? 0);
    if (pStatus === 'paid') {
      if (po.paidAt && po.creditDueDate) {
        if (new Date(po.paidAt) <= new Date(po.creditDueDate)) onTimeRepayments += 1;
      } else {
        onTimeRepayments += 1;
      }
    } else if (pStatus === 'overdue') {
      overdueCount += 1;
      usedCredit += amt;
    } else {
      usedCredit += amt;
    }
  }

  const kycVerified = Boolean(existing?.kycVerified || garage?.verified);
  const tenureDays = garage?.createdAt
    ? Math.max(0, Math.floor((now.getTime() - new Date(garage.createdAt).getTime()) / 86_400_000))
    : 0;

  const metrics = evaluateCreditMetrics({
    kycVerified,
    tenureDays,
    paidInvoices30d,
    volume30d,
    volume90d,
    totalCreditPos: creditPos.length,
    onTimeRepayments,
    overdueCount,
    openComplaints,
    currentStatus: existing?.status || 'locked',
  });

  const overrideLimit = existing?.overrideLimitBdt ?? null;
  let effectiveLimit = metrics.creditLimitBdt;
  let effectiveTier = metrics.tier;
  let effectiveTerm = metrics.termDays;
  let effectiveStatus = metrics.status;

  if (
    overrideLimit !== null &&
    Number(overrideLimit) > 0 &&
    kycVerified &&
    overdueCount === 0 &&
    effectiveStatus !== 'suspended'
  ) {
    effectiveLimit = Math.max(effectiveLimit, Math.round(Number(overrideLimit)));
    if (effectiveTier === 'locked') {
      effectiveTier = 'starter';
      effectiveTerm = 14;
      effectiveStatus = 'active';
    }
  }

  const availableCredit = Math.max(0, Math.round(effectiveLimit - usedCredit));
  const prevLimit = Math.trunc(Number(existing?.creditLimitBdt ?? 0));

  const accountDoc = {
    garageId: gidStr,
    garageName: garage?.name || existing?.garageName || 'Garage',
    kycVerified,
    tier: effectiveTier,
    status: effectiveStatus,
    creditLimitBdt: Math.round(effectiveLimit),
    overrideLimitBdt: overrideLimit,
    usedCreditBdt: Math.round(usedCredit),
    availableCreditBdt: availableCredit,
    termDays: effectiveTerm,
    creditScore: metrics.creditScore,
    riskGrade: metrics.riskGrade,
    metrics: {
      paidInvoices30d,
      volume30d: Math.round(volume30d),
      volume90d: Math.round(volume90d),
      totalCreditPos: creditPos.length,
      onTimeRepayments,
      overdueCount,
      openComplaints,
      tenureDays,
    },
    breakdown: metrics.breakdown,
    updatedAt: now,
  };

  await db.collection('garageCreditAccounts').updateOne(
    { garageId: gidStr },
    { $set: accountDoc, $setOnInsert: { createdAt: now } },
    { upsert: true }
  );

  if (prevLimit !== Math.round(effectiveLimit)) {
    await db.collection('creditLedgerEntries').insertOne({
      garageId: gidStr,
      type: 'limit_change',
      amountBdt: Math.round(effectiveLimit) - prevLimit,
      balanceAfterBdt: Math.round(usedCredit),
      note: `Credit limit updated from BDT ${prevLimit} to BDT ${Math.round(effectiveLimit)} (tier: ${effectiveTier})`,
      createdAt: now,
    });
  }

  const bankDossier = {
    garageId: gidStr,
    garageName: accountDoc.garageName,
    creditScore: metrics.creditScore,
    riskGrade: metrics.riskGrade,
    volume90dBdt: Math.round(volume90d),
    recommendedBankWorkingCapitalBdt: Math.round(volume90d * 0.6),
    onTimeRepayments,
    overdueCount,
    kycVerified,
  };

  return { account: accountDoc, bankDossier };
}
