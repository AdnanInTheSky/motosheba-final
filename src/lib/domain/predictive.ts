// src/lib/domain/predictive.ts — Predictive vehicle health & maintenance engine (Dhaka traffic adjusted)
import { clampNumber } from '../validation';

const VEHICLE_SPECS: Record<string, Record<string, any>> = {
  'toyota-crown': {
    key: 'toyota-crown',
    oilGrade: '0W-20 Full Synthetic',
    oilIntervalKm: 5000,
    airFilterKm: 15000,
    brakePadsKm: 35000,
    brakeFluidKm: 40000,
    coolantKm: 50000,
    transmissionKm: 50000,
    batteryMonths: 36,
  },
  'toyota-harrier': {
    key: 'toyota-harrier',
    oilGrade: '0W-20 Full Synthetic',
    oilIntervalKm: 5000,
    airFilterKm: 15000,
    brakePadsKm: 35000,
    brakeFluidKm: 40000,
    coolantKm: 50000,
    transmissionKm: 50000,
    batteryMonths: 36,
  },
  'toyota-corolla': {
    key: 'toyota-corolla',
    oilGrade: '5W-30 Synthetic',
    oilIntervalKm: 5000,
    airFilterKm: 15000,
    brakePadsKm: 35000,
    brakeFluidKm: 40000,
    coolantKm: 50000,
    transmissionKm: 45000,
    batteryMonths: 30,
  },
  'honda-civic': {
    key: 'honda-civic',
    oilGrade: '0W-20 Full Synthetic',
    oilIntervalKm: 5000,
    airFilterKm: 15000,
    brakePadsKm: 32000,
    brakeFluidKm: 35000,
    coolantKm: 50000,
    transmissionKm: 40000,
    batteryMonths: 30,
  },
  'honda-accord': {
    key: 'honda-accord',
    oilGrade: '0W-20 Full Synthetic',
    oilIntervalKm: 5000,
    airFilterKm: 15000,
    brakePadsKm: 35000,
    brakeFluidKm: 40000,
    coolantKm: 50000,
    transmissionKm: 45000,
    batteryMonths: 36,
  },
  'mazda-cx5': {
    key: 'mazda-cx5',
    oilGrade: '0W-20 Full Synthetic',
    oilIntervalKm: 5000,
    airFilterKm: 15000,
    brakePadsKm: 35000,
    brakeFluidKm: 40000,
    coolantKm: 50000,
    transmissionKm: 50000,
    batteryMonths: 36,
  },
};

const DEFAULT_SPEC = {
  key: 'standard-sedan',
  oilGrade: '5W-30 Synthetic',
  oilIntervalKm: 5000,
  airFilterKm: 15000,
  brakePadsKm: 35000,
  brakeFluidKm: 40000,
  coolantKm: 50000,
  transmissionKm: 45000,
  batteryMonths: 30,
};

const CONSUMABLE_CATALOG = [
  { sku: 'OIL-0W20-TOY', name: 'Toyota Genuine 0W-20 Full Synthetic (4L)', category: 'engineOil', oilGrade: '0W-20', priceBdt: 5400 },
  { sku: 'OIL-5W30-MOB', name: 'Mobil 1 5W-30 Advanced Synthetic (4L)', category: 'engineOil', oilGrade: '5W-30', priceBdt: 5100 },
  { sku: 'FLT-AIR-OEM', name: 'OEM High-Flow Engine Air Filter', category: 'airFilter', priceBdt: 1850 },
  { sku: 'BRK-PAD-ADV', name: 'Advics Ceramic Front Brake Pads (Set)', category: 'brakePads', priceBdt: 6200 },
  { sku: 'BRK-FLD-DOT4', name: 'Bosch DOT-4 Brake Fluid (1L)', category: 'brakeFluid', priceBdt: 1250 },
  { sku: 'CLN-SLLC-TOY', name: 'Super Long Life Pink Coolant (4L)', category: 'coolant', priceBdt: 3100 },
  { sku: 'TRN-CVTF-OEM', name: 'OEM CVT / ATF Transmission Fluid (4L)', category: 'transmissionFluid', priceBdt: 6800 },
  { sku: 'BAT-AGM-BD', name: 'Rahimafrooz / Lucas Maintenance-Free 12V Battery', category: 'battery', priceBdt: 11500 },
  { sku: 'FLT-OIL-OEM', name: 'OEM Spin-On Oil Filter', category: 'engineOil', priceBdt: 850 },
];

export function getVehicleSpec(make = '', model = '') {
  const raw = `${make}-${model}`.toLowerCase().replace(/\s+/g, '-');
  for (const [key, spec] of Object.entries(VEHICLE_SPECS)) {
    if (raw.includes(key)) return spec;
  }
  return DEFAULT_SPEC;
}

export function computeVehicleHealth(
  vehicle: Record<string, any>,
  baseline?: Record<string, any> | null
) {
  const base = baseline || {};
  const spec = getVehicleSpec(vehicle.make || '', vehicle.model || '');
  const currentKm = Math.trunc(clampNumber(base.currentKm ?? vehicle.mileageKm ?? 0, 0, 2_000_000, 0));
  const dailyAvgKm = Math.trunc(clampNumber(base.dailyAvgKm ?? 35, 5, 400, 35));
  const dhakaTraffic = base.dhakaTraffic !== false;
  const trafficFactor = dhakaTraffic ? 0.82 : 1.0;

  const taskDefs: Array<[string, string, number, number, unknown]> = [
    ['engineOil', 'Engine Oil & Filter', spec.oilIntervalKm, 28, base.lastOilChangeKm ?? Math.max(0, currentKm - 3200)],
    ['airFilter', 'Engine Air Filter', spec.airFilterKm, 14, base.lastAirFilterKm ?? Math.max(0, currentKm - 9000)],
    ['brakePads', 'Brake Pads Inspection / Replacement', spec.brakePadsKm, 22, base.lastBrakePadsKm ?? Math.max(0, currentKm - 20000)],
    ['brakeFluid', 'Brake Fluid Flush', spec.brakeFluidKm, 12, base.lastBrakeFluidKm ?? Math.max(0, currentKm - 22000)],
    ['coolant', 'Radiator Coolant Flush', spec.coolantKm, 12, base.lastCoolantKm ?? Math.max(0, currentKm - 25000)],
    ['transmissionFluid', 'Transmission / CVT Fluid', spec.transmissionKm, 12, base.lastTransmissionKm ?? Math.max(0, currentKm - 25000)],
  ];

  const nowMs = Date.now();
  const tasks: Array<Record<string, any>> = [];
  let penalty = 0;

  for (const [key, label, interval, weight, lastKm] of taskDefs) {
    const lastVal = Math.trunc(clampNumber(lastKm, 0, currentKm, 0));
    const drivenSince = Math.max(0, currentKm - lastVal);
    const adjustedInterval = Math.max(1000, Math.round(interval * trafficFactor));
    const remainingKm = adjustedInterval - drivenSince;
    const wearPct = Math.trunc(clampNumber(Math.round((drivenSince / adjustedInterval) * 100), 0, 100, 0));
    const daysRemaining = Math.round(remainingKm / dailyAvgKm);
    const estDueDate = new Date(nowMs + Math.max(0, daysRemaining) * 86_400_000)
      .toISOString()
      .slice(0, 10);

    let status = 'healthy';
    if (remainingKm <= 0) {
      status = 'overdue';
      penalty += weight;
    } else if (wearPct >= 75 || daysRemaining <= 30) {
      status = 'due_soon';
      penalty += Math.round(weight * 0.45);
    } else if (wearPct >= 50) {
      penalty += Math.round(weight * 0.15);
    }

    tasks.push({
      key,
      label,
      weight,
      lastServiceKm: lastVal,
      drivenSinceKm: drivenSince,
      adjustedIntervalKm: adjustedInterval,
      remainingKm,
      wearPct,
      daysRemaining,
      estimatedDueDate: estDueDate,
      status,
    });
  }

  const batteryAge = Math.trunc(clampNumber(base.batteryAgeMonths ?? 14, 0, 120, 14));
  const batteryRemainingMonths = spec.batteryMonths - batteryAge;
  let batteryStatus = 'healthy';
  if (batteryRemainingMonths <= 0) {
    batteryStatus = 'overdue';
    penalty += 12;
  } else if (batteryRemainingMonths <= 6) {
    batteryStatus = 'due_soon';
    penalty += 5;
  }

  const healthScore = Math.max(15, Math.min(100, 100 - penalty));
  const urgentKeys = new Set(tasks.filter((t) => t.status === 'overdue' || t.status === 'due_soon').map((t) => t.key));
  if (batteryStatus === 'overdue' || batteryStatus === 'due_soon') urgentKeys.add('battery');

  const oilGrade = spec.oilGrade;
  const recommendations = CONSUMABLE_CATALOG.filter(
    (item) => !item.oilGrade || oilGrade.includes(item.oilGrade)
  )
    .map((item) => ({
      ...item,
      priority: urgentKeys.has(item.category) ? 'high' : 'routine',
    }))
    .sort((a, b) => {
      const pa = a.priority === 'high' ? 0 : 1;
      const pb = b.priority === 'high' ? 0 : 1;
      return pa !== pb ? pa - pb : a.priceBdt - b.priceBdt;
    });

  return {
    healthScore,
    statusLabel: healthScore >= 80 ? 'Optimal' : healthScore >= 55 ? 'Attention Needed' : 'Service Overdue',
    currentKm,
    dailyAvgKm,
    dhakaTraffic,
    trafficFactor,
    spec,
    tasks,
    battery: {
      ageMonths: batteryAge,
      expectedLifeMonths: spec.batteryMonths,
      remainingMonths: batteryRemainingMonths,
      status: batteryStatus,
    },
    recommendations: recommendations.slice(0, 6),
  };
}
