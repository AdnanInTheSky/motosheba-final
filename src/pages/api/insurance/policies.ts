import type { APIRoute } from 'astro';
import { handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { getOptionalUser, requireAuth } from '../../../lib/auth';
import { dispatchNotification } from '../../../lib/domain/notifications';
import { getDb } from '../../../lib/mongodb';
import { utcNow } from '../../../lib/serializers';

const DEFAULT_POLICY_CATALOG = [
  {
    code: 'COMP-SHIELD',
    name: 'Comprehensive Motor Shield',
    provider: 'Green Delta Insurance (Partner)',
    coverageType: 'comprehensive',
    baseRatePct: 2.1,
    deductibleBdt: 5000,
    highlights: [
      'Own damage + theft + fire',
      'Third-party liability',
      'Flood & cyclone cover',
    ],
  },
  {
    code: 'ZERO-DEP',
    name: 'Zero-Depreciation Executive Plan',
    provider: 'Reliance Insurance BD (Partner)',
    coverageType: 'zero-dep',
    baseRatePct: 2.65,
    deductibleBdt: 2500,
    highlights: [
      '100% parts replacement without depreciation',
      'Cashless certified garage repair',
      '24/7 towing',
    ],
  },
  {
    code: 'THIRD-PARTY',
    name: 'BRTA Statutory Third-Party',
    provider: 'Sadharan Bima / Partner',
    coverageType: 'third-party',
    baseRatePct: 0.45,
    deductibleBdt: 0,
    highlights: ['Mandatory BRTA legal liability', 'Instant digital certificate'],
  },
];

function parseUtcYmd(dateStr: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== mo - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return dt;
}

export const GET: APIRoute = async ({ request, url }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await getOptionalUser(request, db);

    const allItems = url.searchParams.get('all');
    let userPolicies: Array<Record<string, any>> = [];
    if (user) {
      const filt =
        allItems === 'true' && (user.role === 'admin' || user.role === 'provider')
          ? {}
          : { holderId: user.id };
      userPolicies = await db
        .collection('userInsurancePolicies')
        .find(filt)
        .sort({ renewalDate: 1 })
        .limit(50)
        .toArray();
    }

    return jsonResponse({ catalog: DEFAULT_POLICY_CATALOG, userPolicies });
  });

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);

    const scanAll = Boolean(body.scanAll) && (user.role === 'admin' || user.role === 'provider');
    const filt: Record<string, any> = { status: 'active' };
    if (!scanAll) {
      filt.holderId = user.id;
    }

    const policies = await db.collection('userInsurancePolicies').find(filt).limit(200).toArray();
    const now = utcNow();
    const todayStr = now.toISOString().slice(0, 10);
    const notified: Array<{ policyNumber: string; daysLeft: number }> = [];

    for (const pol of policies) {
      const rStr = pol.renewalDate;
      if (!rStr) continue;
      const ymd = String(rStr).slice(0, 10);
      const rDt = parseUtcYmd(ymd);
      if (!rDt) continue;

      const daysLeft = Math.floor((rDt.getTime() - now.getTime()) / (24 * 60 * 60 * 1000));
      if (daysLeft >= 0 && daysLeft <= 30) {
        await dispatchNotification(db, {
          eventKey: 'insurance.renewal_reminder',
          eventId: `${pol.policyNumber}:${todayStr}`,
          userId: pol.holderId,
          phone: pol.holderPhone,
          email: pol.holderEmail,
          data: {
            customerName: pol.holderName || 'Policyholder',
            policyNumber: pol.policyNumber,
            vehicleLabel: pol.vehicleLabel || 'Vehicle',
            renewalDate: ymd,
            daysLeft,
          },
        });
        notified.push({ policyNumber: pol.policyNumber, daysLeft });
      }
    }

    return jsonResponse({
      ok: true,
      scanned: policies.length,
      notifiedCount: notified.length,
      notified,
    });
  });
