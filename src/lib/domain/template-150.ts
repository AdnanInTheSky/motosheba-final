// src/lib/domain/template-150.ts — 150-Point Digital Vehicle Inspection template, summary & history compiler
import crypto from 'node:crypto';
import type { Db } from 'mongodb';
import { utcNow } from '../serializers';
import { sanitize } from '../validation';

export const TEMPLATE_VERSION = '2026.1-BD-150';
export const INSPECTION_STATUSES = [
  'Passed',
  'Minor Issue',
  'Major Issue',
  'Not Applicable',
  'Not Inspected',
] as const;

export const REPORT_DISCLAIMER =
  'This MotoSheba 150-Point Digital Inspection Report reflects the observed condition at the time of inspection ' +
  'and does not constitute an implied mechanical warranty or guarantee of future roadworthiness.';

const CATEGORY_CATALOG = [
  { code: 'EXT', name: 'Exterior Body & Paint', count: 15, criticalIndices: new Set([1, 2, 11]) },
  { code: 'INT', name: 'Interior & Cabin', count: 14, criticalIndices: new Set([1, 8]) },
  { code: 'ENG', name: 'Engine & Mechanical', count: 16, criticalIndices: new Set([1, 2, 3, 4, 7]) },
  { code: 'TRN', name: 'Transmission & Drivetrain', count: 12, criticalIndices: new Set([1, 2, 3]) },
  { code: 'BRK', name: 'Braking System', count: 12, criticalIndices: new Set([1, 2, 3, 4, 5]) },
  { code: 'SUS', name: 'Suspension & Steering', count: 12, criticalIndices: new Set([1, 2, 3]) },
  { code: 'ELC', name: 'Electrical & Electronics', count: 14, criticalIndices: new Set([1, 2, 6]) },
  { code: 'TIR', name: 'Tires & Wheels', count: 10, criticalIndices: new Set([1, 2, 3]) },
  { code: 'SAF', name: 'Safety Equipment', count: 10, criticalIndices: new Set([1, 2, 3, 4]) },
  { code: 'DOC', name: 'Documents & Registration', count: 11, criticalIndices: new Set([1, 2, 3, 4]) },
  { code: 'CHS', name: 'Chassis & Structural', count: 12, criticalIndices: new Set([1, 2, 3, 4, 5]) },
  { code: 'CLX', name: 'Cooling & Exhaust', count: 12, criticalIndices: new Set([1, 2, 3]) },
];

export function build150PointTemplate() {
  const categories: Array<Record<string, any>> = [];
  const flatItems: Array<Record<string, any>> = [];
  let globalIdx = 0;

  for (const cat of CATEGORY_CATALOG) {
    const catItems: Array<Record<string, any>> = [];
    for (let i = 1; i <= cat.count; i++) {
      globalIdx += 1;
      const itemId = `${cat.code}-${String(i).padStart(2, '0')}`;
      const item = {
        itemId,
        number: globalIdx,
        categoryCode: cat.code,
        categoryName: cat.name,
        label: `${cat.name} — Checkpoint ${i}`,
        isCritical: cat.criticalIndices.has(i),
      };
      catItems.push(item);
      flatItems.push(item);
    }
    categories.push({
      code: cat.code,
      name: cat.name,
      itemCount: cat.count,
      items: catItems,
    });
  }

  return {
    version: TEMPLATE_VERSION,
    name: 'MotoSheba Bangladesh 150-Point Digital Inspection',
    totalPoints: flatItems.length,
    statuses: [...INSPECTION_STATUSES],
    categories,
    items: flatItems,
    active: true,
  };
}

export const INSPECTION_TEMPLATE_150 = build150PointTemplate();

export function createInitialResponses(): Array<Record<string, any>> {
  return INSPECTION_TEMPLATE_150.items.map((item) => ({
    itemId: item.itemId,
    categoryCode: item.categoryCode,
    categoryName: item.categoryName,
    label: item.label,
    isCritical: item.isCritical,
    status: 'Not Inspected',
    notes: '',
    imageUrl: '',
  }));
}

export function validateImageRef(url: unknown): string {
  const s = String(url ?? '').trim();
  if (!s) return '';
  if (s.startsWith('data:image/')) {
    const allowed = ['data:image/jpeg', 'data:image/jpg', 'data:image/png', 'data:image/webp'];
    if (allowed.some((p) => s.toLowerCase().startsWith(p)) && s.length <= 350_000) {
      return s;
    }
    return '';
  }
  if ((s.startsWith('/images/') || s.startsWith('http://') || s.startsWith('https://')) && s.length <= 500) {
    return s;
  }
  return '';
}

export function mergeResponses(
  existing?: Array<Record<string, any>> | null,
  incoming?: Array<Record<string, any>> | null
): Array<Record<string, any>> {
  const base = new Map<string, Record<string, any>>();
  for (const r of existing || createInitialResponses()) {
    base.set(r.itemId, { ...r });
  }
  const validSet = new Set<string>(INSPECTION_STATUSES);
  for (const raw of incoming || []) {
    if (!raw || typeof raw !== 'object') continue;
    const iid = String(raw.itemId ?? '');
    const cur = base.get(iid);
    if (!cur) continue;
    const status = String(raw.status ?? cur.status);
    if (validSet.has(status)) cur.status = status;
    if ('notes' in raw) cur.notes = sanitize(raw.notes, 400);
    if ('imageUrl' in raw) cur.imageUrl = validateImageRef(raw.imageUrl);
  }
  return INSPECTION_TEMPLATE_150.items.map((item) => base.get(item.itemId)!);
}

export function computeInspectionSummary(responses: Array<Record<string, any>>) {
  const total = responses.length || 150;
  const counts: Record<string, number> = {
    Passed: 0,
    'Minor Issue': 0,
    'Major Issue': 0,
    'Not Applicable': 0,
    'Not Inspected': 0,
  };
  const validSet = new Set<string>(INSPECTION_STATUSES);
  const catStats = new Map<string, Record<string, any>>();
  const criticalFindings: Array<Record<string, any>> = [];

  for (const r of responses) {
    const st = validSet.has(r.status) ? r.status : 'Not Inspected';
    counts[st] += 1;
    const code = r.categoryCode || 'GEN';
    if (!catStats.has(code)) {
      catStats.set(code, {
        code,
        name: r.categoryName || code,
        total: 0,
        passed: 0,
        minor: 0,
        major: 0,
        na: 0,
        notInspected: 0,
      });
    }
    const cs = catStats.get(code)!;
    cs.total += 1;
    if (st === 'Passed') cs.passed += 1;
    else if (st === 'Minor Issue') cs.minor += 1;
    else if (st === 'Major Issue') cs.major += 1;
    else if (st === 'Not Applicable') cs.na += 1;
    else cs.notInspected += 1;

    if (st === 'Major Issue' || (st === 'Minor Issue' && r.isCritical)) {
      criticalFindings.push({
        itemId: r.itemId,
        categoryName: r.categoryName,
        label: r.label,
        status: st,
        notes: r.notes || '',
      });
    }
  }

  const inspectedPoints =
    counts['Passed'] + counts['Minor Issue'] + counts['Major Issue'] + counts['Not Applicable'];
  const applicableEvaluated = counts['Passed'] + counts['Minor Issue'] + counts['Major Issue'];
  const completionPct = Math.round((inspectedPoints / total) * 1000) / 10;
  const passRate =
    applicableEvaluated > 0 ? Math.round((counts['Passed'] / applicableEvaluated) * 1000) / 10 : 0;

  let completionLabel = 'Not Started';
  if (completionPct === 100) completionLabel = 'Fully Inspected (100%)';
  else if (completionPct >= 75) completionLabel = 'Substantially Inspected';
  else if (completionPct > 0) completionLabel = 'Partially Inspected (Incomplete)';

  return {
    totalPoints: total,
    inspectedPoints,
    passedCount: counts['Passed'],
    minorIssueCount: counts['Minor Issue'],
    majorIssueCount: counts['Major Issue'],
    notApplicableCount: counts['Not Applicable'],
    notInspectedCount: counts['Not Inspected'],
    completionPercentage: completionPct,
    completionLabel,
    passRateAmongInspected: passRate,
    criticalFindingsCount: criticalFindings.length,
    criticalFindings,
    categoryBreakdown: Array.from(catStats.values()),
  };
}

export function generateReferenceCode(): string {
  return `MS-INSP-${utcNow().getUTCFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

export async function compileVehicleHistory(
  db: Db,
  vehicle: Record<string, any>,
  opts: { includeOwnerPii?: boolean; excludeInspectionId?: string | null } = {}
) {
  const vidStr = String(vehicle._id);
  const [serviceRecords, legacyInspections, rawPriorDigital, bookings, aiFlags] = await Promise.all([
    db.collection('serviceRecords').find({ vehicleId: vidStr }).sort({ serviceDate: -1 }).limit(30).toArray(),
    db.collection('vehicleInspections').find({ vehicleId: vidStr }).sort({ inspectionDate: -1 }).limit(15).toArray(),
    db
      .collection('digitalInspections')
      .find({ vehicleId: vidStr, status: 'submitted' }, { projection: { responses: 0 } })
      .sort({ inspectionDate: -1 })
      .limit(15)
      .toArray(),
    db.collection('bookings').find({ vehicleId: vidStr }).sort({ createdAt: -1 }).limit(20).toArray(),
    vehicle.chassisNo
      ? db
          .collection('aiFlags')
          .find({ 'extracted.chassisNo': vehicle.chassisNo })
          .sort({ createdAt: -1 })
          .limit(10)
          .toArray()
      : Promise.resolve([]),
  ]);

  const priorDigital = opts.excludeInspectionId
    ? rawPriorDigital.filter((d) => String(d._id) !== String(opts.excludeInspectionId))
    : rawPriorDigital;

  const ownerSection = opts.includeOwnerPii
    ? { ownerName: vehicle.ownerName || '', redacted: false }
    : { ownerName: 'Redacted for privacy', redacted: true };

  return {
    owner: ownerSection,
    serviceRecords,
    serviceRecordsNotice: serviceRecords.length ? null : 'No recorded information available',
    legacyInspections,
    previousDigitalInspections: priorDigital,
    bookingsCount: bookings.length,
    documentFlags: aiFlags,
    brtaExpiries: vehicle.brtaExpiries || {},
  };
}

export function compareInspections(older: Record<string, any>, newer: Record<string, any>) {
  const oldMap = new Map<string, Record<string, any>>();
  const newMap = new Map<string, Record<string, any>>();
  for (const r of older.responses || []) oldMap.set(r.itemId, r);
  for (const r of newer.responses || []) newMap.set(r.itemId, r);

  const changes: Array<Record<string, any>> = [];
  for (const item of INSPECTION_TEMPLATE_150.items) {
    const oSt = oldMap.get(item.itemId)?.status ?? 'Not Inspected';
    const nSt = newMap.get(item.itemId)?.status ?? 'Not Inspected';
    if (oSt !== nSt) {
      changes.push({
        itemId: item.itemId,
        categoryName: item.categoryName,
        label: item.label,
        previousStatus: oSt,
        currentStatus: nSt,
      });
    }
  }

  return {
    olderInspectionId: String(older._id),
    newerInspectionId: String(newer._id),
    olderDate: older.inspectionDate,
    newerDate: newer.inspectionDate,
    mileageDeltaKm: Math.trunc(Number(newer.mileageKm || 0)) - Math.trunc(Number(older.mileageKm || 0)),
    changedItemsCount: changes.length,
    changes,
  };
}
