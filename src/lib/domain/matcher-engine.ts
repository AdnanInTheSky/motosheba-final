// src/lib/domain/matcher-engine.ts — Rule-based financing & insurance eligibility matcher
import { clampNumber, sanitize } from '../validation';

export const EMPLOYMENT_TYPES = [
  'salaried',
  'govt_service',
  'business_owner',
  'self_employed',
  'freelancer',
  'retired',
  'student',
  'unemployed',
] as const;

export const CREDIT_CATEGORIES = [
  'excellent',
  'good',
  'fair',
  'building',
  'limited',
  'not_assessed',
] as const;

export const VEHICLE_CATEGORIES = [
  'sedan',
  'suv',
  'hatchback',
  'microbus',
  'pickup',
  'motorcycle',
  'commercial_van',
  'hybrid_ev',
] as const;

export const VEHICLE_CONDITIONS = ['new', 'reconditioned', 'used'] as const;
export const VEHICLE_USAGES = ['personal', 'commercial'] as const;

export const SAMPLE_FINANCING_PRODUCTS: Array<Record<string, any>> = [
  {
    code: 'FIN-BD-PRIME-AUTO',
    institutionName: 'City Bank Auto Finance (Simulated)',
    productName: 'Prime Auto Loan',
    minAmount: 300_000,
    maxAmount: 8_000_000,
    minMonthlyIncome: 50_000,
    minDownPaymentPct: 20,
    interestRatePct: 11.25,
    processingFeePct: 1.0,
    minTenureMonths: 12,
    maxTenureMonths: 72,
    maxDtiPct: 50,
    maxVehicleAge: 10,
    minEmploymentYears: 1,
    allowedEmploymentTypes: ['salaried', 'govt_service', 'business_owner', 'self_employed'],
    allowedVehicleCategories: ['sedan', 'suv', 'hatchback', 'hybrid_ev'],
    allowedConditions: ['new', 'reconditioned', 'used'],
    allowedUsages: ['personal'],
    active: true,
  },
  {
    code: 'FIN-BD-GREEN-HYBRID',
    institutionName: 'BRAC Bank Green Mobility (Simulated)',
    productName: 'Eco Hybrid & EV Auto Loan',
    minAmount: 500_000,
    maxAmount: 12_000_000,
    minMonthlyIncome: 65_000,
    minDownPaymentPct: 15,
    interestRatePct: 10.25,
    processingFeePct: 0.75,
    minTenureMonths: 12,
    maxTenureMonths: 84,
    maxDtiPct: 55,
    maxVehicleAge: 8,
    minEmploymentYears: 1,
    allowedEmploymentTypes: ['salaried', 'govt_service', 'business_owner', 'self_employed', 'freelancer'],
    allowedVehicleCategories: ['sedan', 'suv', 'hybrid_ev'],
    allowedConditions: ['new', 'reconditioned'],
    allowedUsages: ['personal'],
    active: true,
  },
  {
    code: 'FIN-BD-RECON-FLEX',
    institutionName: 'IDLC Auto Finance (Simulated)',
    productName: 'Reconditioned Flex Auto Loan',
    minAmount: 400_000,
    maxAmount: 10_000_000,
    minMonthlyIncome: 55_000,
    minDownPaymentPct: 20,
    interestRatePct: 11.75,
    processingFeePct: 1.0,
    minTenureMonths: 12,
    maxTenureMonths: 60,
    maxDtiPct: 50,
    maxVehicleAge: 12,
    minEmploymentYears: 1,
    allowedEmploymentTypes: ['salaried', 'govt_service', 'business_owner', 'self_employed', 'freelancer'],
    allowedVehicleCategories: ['sedan', 'suv', 'hatchback', 'microbus', 'hybrid_ev'],
    allowedConditions: ['reconditioned', 'used'],
    allowedUsages: ['personal', 'commercial'],
    active: true,
  },
  {
    code: 'FIN-BD-EXEC-PREMIUM',
    institutionName: 'EBL Priority Auto (Simulated)',
    productName: 'Executive Premium Vehicle Finance',
    minAmount: 2_000_000,
    maxAmount: 25_000_000,
    minMonthlyIncome: 150_000,
    minDownPaymentPct: 25,
    interestRatePct: 10.75,
    processingFeePct: 0.5,
    minTenureMonths: 12,
    maxTenureMonths: 72,
    maxDtiPct: 55,
    maxVehicleAge: 7,
    minEmploymentYears: 2,
    allowedEmploymentTypes: ['salaried', 'govt_service', 'business_owner'],
    allowedVehicleCategories: ['sedan', 'suv', 'hybrid_ev'],
    allowedConditions: ['new', 'reconditioned'],
    allowedUsages: ['personal'],
    active: true,
  },
  {
    code: 'FIN-BD-COMMERCIAL',
    institutionName: 'LankaBangla Commercial Fleet (Simulated)',
    productName: 'Commercial Fleet & Microbus Loan',
    minAmount: 500_000,
    maxAmount: 15_000_000,
    minMonthlyIncome: 60_000,
    minDownPaymentPct: 25,
    interestRatePct: 12.5,
    processingFeePct: 1.25,
    minTenureMonths: 12,
    maxTenureMonths: 60,
    maxDtiPct: 55,
    maxVehicleAge: 10,
    minEmploymentYears: 2,
    allowedEmploymentTypes: ['business_owner', 'self_employed'],
    allowedVehicleCategories: ['microbus', 'pickup', 'commercial_van'],
    allowedConditions: ['new', 'reconditioned', 'used'],
    allowedUsages: ['commercial'],
    active: true,
  },
  {
    code: 'FIN-BD-MOTO-EXPRESS',
    institutionName: 'Prime Bank Two-Wheeler (Simulated)',
    productName: 'Moto Express Bike Loan',
    minAmount: 80_000,
    maxAmount: 600_000,
    minMonthlyIncome: 22_000,
    minDownPaymentPct: 15,
    interestRatePct: 12.0,
    processingFeePct: 1.0,
    minTenureMonths: 6,
    maxTenureMonths: 36,
    maxDtiPct: 45,
    maxVehicleAge: 5,
    minEmploymentYears: 0.5,
    allowedEmploymentTypes: ['salaried', 'govt_service', 'business_owner', 'self_employed', 'freelancer'],
    allowedVehicleCategories: ['motorcycle'],
    allowedConditions: ['new', 'used'],
    allowedUsages: ['personal', 'commercial'],
    active: true,
  },
];

export const SAMPLE_INSURANCE_POLICIES: Array<Record<string, any>> = [
  {
    code: 'INS-BD-COMP-SHIELD',
    providerName: 'Green Delta Insurance (Simulated)',
    policyName: 'Comprehensive Motor Shield',
    coverageType: 'comprehensive',
    allowedVehicleCategories: ['sedan', 'suv', 'hatchback', 'hybrid_ev'],
    allowedUsages: ['personal'],
    maxVehicleAge: 15,
    deductibleAmount: 5000,
    premiumRules: {
      baseRatePct: 2.1,
      ageLoadingPerYearPct: 0.08,
      maxAgeLoadingPct: 0.8,
      commercialLoadingPct: 0.5,
      ccSurcharge: 1500,
      ncbMaxPct: 25,
      minPremium: 8500,
      vatPct: 15,
      stampDuty: 500,
    },
    active: true,
  },
  {
    code: 'INS-BD-ZERO-DEP',
    providerName: 'Reliance Insurance BD (Simulated)',
    policyName: 'Zero-Depreciation Executive Cover',
    coverageType: 'zero_dep',
    allowedVehicleCategories: ['sedan', 'suv', 'hybrid_ev'],
    allowedUsages: ['personal'],
    maxVehicleAge: 7,
    deductibleAmount: 2500,
    premiumRules: {
      baseRatePct: 2.65,
      ageLoadingPerYearPct: 0.1,
      maxAgeLoadingPct: 0.6,
      commercialLoadingPct: 0.5,
      ccSurcharge: 2000,
      ncbMaxPct: 25,
      minPremium: 12000,
      vatPct: 15,
      stampDuty: 500,
    },
    active: true,
  },
  {
    code: 'INS-BD-HYBRID-PLUS',
    providerName: 'Pioneer Insurance (Simulated)',
    policyName: 'Hybrid & EV Battery Protect',
    coverageType: 'comprehensive',
    allowedVehicleCategories: ['hybrid_ev', 'sedan', 'suv'],
    allowedUsages: ['personal'],
    maxVehicleAge: 10,
    deductibleAmount: 4000,
    premiumRules: {
      baseRatePct: 2.25,
      ageLoadingPerYearPct: 0.08,
      maxAgeLoadingPct: 0.7,
      commercialLoadingPct: 0.4,
      ccSurcharge: 1500,
      ncbMaxPct: 25,
      minPremium: 10000,
      vatPct: 15,
      stampDuty: 500,
    },
    active: true,
  },
  {
    code: 'INS-BD-THIRD-PARTY',
    providerName: 'Sadharan Bima (Simulated)',
    policyName: 'Statutory Third-Party Liability',
    coverageType: 'third_party',
    allowedVehicleCategories: [
      'sedan',
      'suv',
      'hatchback',
      'microbus',
      'pickup',
      'motorcycle',
      'commercial_van',
      'hybrid_ev',
    ],
    allowedUsages: ['personal', 'commercial'],
    maxVehicleAge: 25,
    deductibleAmount: 0,
    premiumRules: {
      baseRatePct: 0.45,
      ageLoadingPerYearPct: 0.0,
      maxAgeLoadingPct: 0.0,
      commercialLoadingPct: 0.15,
      ccSurcharge: 500,
      ncbMaxPct: 15,
      minPremium: 3500,
      vatPct: 15,
      stampDuty: 500,
    },
    active: true,
  },
  {
    code: 'INS-BD-COMMERCIAL-COMP',
    providerName: 'Pragati Insurance (Simulated)',
    policyName: 'Commercial Fleet Comprehensive',
    coverageType: 'comprehensive',
    allowedVehicleCategories: ['microbus', 'pickup', 'commercial_van'],
    allowedUsages: ['commercial'],
    maxVehicleAge: 12,
    deductibleAmount: 10000,
    premiumRules: {
      baseRatePct: 2.4,
      ageLoadingPerYearPct: 0.1,
      maxAgeLoadingPct: 0.8,
      commercialLoadingPct: 0.6,
      ccSurcharge: 2500,
      ncbMaxPct: 20,
      minPremium: 14000,
      vatPct: 15,
      stampDuty: 500,
    },
    active: true,
  },
  {
    code: 'INS-BD-MOTO-COMP',
    providerName: 'Phoenix Insurance (Simulated)',
    policyName: 'Two-Wheeler Comprehensive Shield',
    coverageType: 'comprehensive',
    allowedVehicleCategories: ['motorcycle'],
    allowedUsages: ['personal', 'commercial'],
    maxVehicleAge: 10,
    deductibleAmount: 1500,
    premiumRules: {
      baseRatePct: 2.0,
      ageLoadingPerYearPct: 0.05,
      maxAgeLoadingPct: 0.4,
      commercialLoadingPct: 0.3,
      ccSurcharge: 300,
      ncbMaxPct: 20,
      minPremium: 2500,
      vatPct: 15,
      stampDuty: 500,
    },
    active: true,
  },
];

export function calculateEmi(
  principal: number,
  annualRatePct: number,
  termMonths: number,
  processingFeePct = 1.0
) {
  const p = Math.max(0, Number(principal));
  const months = Math.max(1, Math.trunc(Number(termMonths)));
  const r = Number(annualRatePct) / 100 / 12;
  const emi = r <= 0 ? p / months : (p * r * (1 + r) ** months) / ((1 + r) ** months - 1);
  const totalPayable = emi * months;
  const fee = Math.round((p * Number(processingFeePct)) / 100);
  return {
    principal: Math.round(p),
    monthlyEmi: Math.round(emi),
    totalInterest: Math.round(totalPayable - p),
    processingFee: fee,
    totalPayable: Math.round(totalPayable + fee),
  };
}

export function evaluateFinancingProduct(
  product: Record<string, any>,
  vehicle: Record<string, any>,
  profile: Record<string, any>
) {
  const currentYear = new Date().getUTCFullYear();
  const price = Number(vehicle.price || 0);
  const year = Math.trunc(Number(vehicle.year || currentYear));
  const age = Math.max(0, currentYear - year);
  const category = String(vehicle.category || 'sedan').toLowerCase();
  const condition = String(vehicle.condition || 'reconditioned').toLowerCase();
  const usage = String(vehicle.usage || 'personal').toLowerCase();

  const monthlyIncome = Number(profile.monthlyIncome || 0);
  const existingDebt = Number(profile.existingMonthlyDebt || 0);
  const downPayment = Number(profile.downPayment || 0);
  const preferredTenure = Math.trunc(Number(profile.preferredTenureMonths || 60));
  const empType = String(profile.employmentType || 'salaried').toLowerCase();
  const empYears = Number(profile.employmentYears ?? 1);

  const dpPct = price > 0 ? (downPayment / price) * 100 : 0;
  const loanAmount = Math.max(0, price - downPayment);
  const minT = Math.trunc(Number(product.minTenureMonths || 12));
  const maxT = Math.trunc(Number(product.maxTenureMonths || 72));
  const effTenure = Math.max(minT, Math.min(maxT, preferredTenure));
  const emiInfo = calculateEmi(
    loanAmount,
    Number(product.interestRatePct || 11.5),
    effTenure,
    Number(product.processingFeePct || 1.0)
  );

  const hardFails: string[] = [];
  const softFlags: string[] = [];
  let score = 0;

  if (product.active === false) hardFails.push('Product is inactive');
  if (loanAmount < Number(product.minAmount || 0) || loanAmount > Number(product.maxAmount || 1e12)) {
    hardFails.push(`Loan amount BDT ${Math.round(loanAmount).toLocaleString('en-US')} outside product bounds`);
  }

  const allowedEmp: string[] = product.allowedEmploymentTypes || [...EMPLOYMENT_TYPES];
  if (!allowedEmp.includes(empType)) {
    hardFails.push(`Employment type '${empType}' is not eligible`);
  }
  const minEmpYrs = Number(product.minEmploymentYears || 0);
  if (empYears < minEmpYrs * 0.6) {
    hardFails.push(`Minimum employment tenure (${minEmpYrs} yrs) not met`);
  } else if (empYears < minEmpYrs) {
    softFlags.push(`Employment tenure slightly below ${minEmpYrs} yrs`);
  }

  const minInc = Math.max(1, Number(product.minMonthlyIncome || 30_000));
  const incRatio = monthlyIncome / minInc;
  if (incRatio >= 1.5) score += 25;
  else if (incRatio >= 1.2) score += 22;
  else if (incRatio >= 1.0) score += 18;
  else if (incRatio >= 0.85) {
    score += 10;
    softFlags.push('Monthly income slightly below product threshold');
  } else {
    hardFails.push(`Monthly income below required BDT ${Math.round(minInc).toLocaleString('en-US')}`);
  }

  const minDp = Number(product.minDownPaymentPct || 20);
  if (dpPct >= minDp + 10) score += 20;
  else if (dpPct >= minDp) score += 16;
  else if (dpPct >= minDp - 5) {
    score += 9;
    softFlags.push('Down payment slightly below preferred minimum');
  } else {
    hardFails.push(`Down payment (${dpPct.toFixed(1)}%) below required ${minDp}%`);
  }

  if ((product.allowedVehicleCategories || []).includes(category)) score += 8;
  else hardFails.push(`Vehicle category '${category}' not supported`);

  const maxAge = Math.trunc(Number(product.maxVehicleAge || 10));
  if (age <= maxAge) score += 7;
  else if (age === maxAge + 1) {
    score += 3;
    softFlags.push('Vehicle age is 1 year above standard cap (exception required)');
  } else {
    hardFails.push(`Vehicle age (${age} yrs) exceeds limit (${maxAge} yrs)`);
  }

  if ((product.allowedConditions || ['new', 'reconditioned', 'used']).includes(condition)) score += 3;
  else hardFails.push(`Vehicle condition '${condition}' not supported`);

  if ((product.allowedUsages || ['personal']).includes(usage)) score += 2;
  else hardFails.push(`Vehicle usage '${usage}' not supported`);

  const maxDti = Number(product.maxDtiPct || 50);
  const dtiPct = monthlyIncome > 0 ? ((existingDebt + emiInfo.monthlyEmi) / monthlyIncome) * 100 : 100;
  if (dtiPct <= 35) score += 20;
  else if (dtiPct <= maxDti) score += 15;
  else if (dtiPct <= maxDti + 10) {
    score += 8;
    softFlags.push(`DTI (${dtiPct.toFixed(1)}%) slightly exceeds ${maxDti}%`);
  } else {
    hardFails.push(`DTI (${dtiPct.toFixed(1)}%) exceeds affordability cap`);
  }

  const diff = Math.abs(preferredTenure - effTenure);
  if (diff === 0) score += 15;
  else if (diff <= 12) score += 11;
  else if (diff <= 24) {
    score += 7;
    softFlags.push('Preferred tenure adjusted to fit product range');
  } else {
    score += 3;
    softFlags.push('Significant tenure adjustment required');
  }

  const status = hardFails.length > 0 ? 'Not Eligible' : softFlags.length > 0 || score < 70 ? 'Potentially Eligible' : 'Eligible';

  return {
    productId: String(product._id ?? product.code),
    code: product.code,
    institutionName: product.institutionName,
    productName: product.productName,
    interestRatePct: product.interestRatePct,
    effectiveTenureMonths: effTenure,
    loanAmount: Math.round(loanAmount),
    dtiPct: Math.round(dtiPct * 10) / 10,
    score,
    status,
    hardFails,
    softFlags,
    emi: emiInfo,
  };
}

export function calculatePolicyPremium(
  policy: Record<string, any>,
  vehicle: Record<string, any>,
  ncbYears = 0
) {
  const rules = policy.premiumRules || {};
  const currentYear = new Date().getUTCFullYear();
  const price = Number(vehicle.price || 2_000_000);
  const age = Math.max(0, currentYear - Math.trunc(Number(vehicle.year || currentYear)));
  const isComm = String(vehicle.usage || 'personal').toLowerCase() === 'commercial';

  const baseRate = Number(rules.baseRatePct ?? 2.1);
  const ageLoad = Math.min(
    Number(rules.maxAgeLoadingPct ?? 0.8),
    age * Number(rules.ageLoadingPerYearPct ?? 0.08)
  );
  const commLoad = isComm ? Number(rules.commercialLoadingPct ?? 0.5) : 0;
  const effRate = baseRate + ageLoad + commLoad;

  const gross = Math.round((price * effRate) / 100 + Number(rules.ccSurcharge ?? 1200));
  const ncb = Math.trunc(clampNumber(ncbYears, 0, 5, 0));
  const ncbPct = Math.min(Math.trunc(Number(rules.ncbMaxPct ?? 25)), ncb * 5);
  const ncbDisc = Math.round((gross * ncbPct) / 100);
  const netBeforeVat = Math.max(Number(rules.minPremium ?? 3500), gross - ncbDisc);
  const vatPct = Number(rules.vatPct ?? 15);
  const vat = Math.round((netBeforeVat * vatPct) / 100);
  const stamp = Math.trunc(Number(rules.stampDuty ?? 500));
  const annual = Math.round(netBeforeVat + vat + stamp);

  return {
    effectiveRatePct: Math.round(effRate * 100) / 100,
    grossPremium: gross,
    ncbDiscountPct: ncbPct,
    netBeforeVat: Math.round(netBeforeVat),
    vatAmount: vat,
    stampDuty: stamp,
    estimatedAnnualPremium: annual,
    monthlyEquivalent: Math.round(annual / 12),
  };
}

export function evaluateInsurancePolicy(
  policy: Record<string, any>,
  vehicle: Record<string, any>,
  prefs?: Record<string, any> | null
) {
  const p = prefs || {};
  const currentYear = new Date().getUTCFullYear();
  const age = Math.max(0, currentYear - Math.trunc(Number(vehicle.year || currentYear)));
  const category = String(vehicle.category || 'sedan').toLowerCase();
  const usage = String(vehicle.usage || 'personal').toLowerCase();
  const desiredCov = String(p.coverageType || 'comprehensive').toLowerCase().replace(/-/g, '_');
  const polCov = String(policy.coverageType || 'comprehensive').toLowerCase().replace(/-/g, '_');

  const hardFails: string[] = [];
  const softFlags: string[] = [];
  let score = 0;

  if ((policy.allowedVehicleCategories || []).includes(category)) score += 30;
  else hardFails.push(`Category '${category}' not covered`);

  if ((policy.allowedUsages || ['personal']).includes(usage)) score += 20;
  else hardFails.push(`Usage '${usage}' not covered`);

  const maxAge = Math.trunc(Number(policy.maxVehicleAge || 15));
  if (age <= maxAge) score += 25;
  else if (age === maxAge + 1) {
    score += 10;
    softFlags.push('Vehicle age is 1 year above policy cap');
  } else {
    hardFails.push(`Vehicle age (${age} yrs) exceeds max (${maxAge} yrs)`);
  }

  if (polCov === desiredCov) score += 25;
  else if (
    (polCov === 'comprehensive' && desiredCov === 'zero_dep') ||
    (polCov === 'zero_dep' && desiredCov === 'comprehensive')
  ) {
    score += 15;
    softFlags.push('Close coverage alternative');
  } else {
    score += 5;
    softFlags.push('Different coverage tier from preference');
  }

  const premium = calculatePolicyPremium(policy, vehicle, Math.trunc(Number(p.claimFreeYears || 0)));
  const status =
    hardFails.length > 0 ? 'Not Eligible' : softFlags.length > 0 || score < 75 ? 'Potentially Eligible' : 'Eligible';

  return {
    policyId: String(policy._id ?? policy.code),
    code: policy.code,
    providerName: policy.providerName,
    policyName: policy.policyName,
    coverageType: polCov,
    deductibleAmount: policy.deductibleAmount ?? 5000,
    score,
    status,
    hardFails,
    softFlags,
    premium,
  };
}

export function normalizeFinancialProfile(raw: Record<string, any>) {
  const emp = sanitize(raw.employmentType, 30).toLowerCase();
  const credit = sanitize(raw.creditCategory, 30).toLowerCase();
  return {
    monthlyIncome: Math.round(clampNumber(raw.monthlyIncome, 0, 100_000_000, 0)),
    existingMonthlyDebt: Math.round(clampNumber(raw.existingMonthlyDebt, 0, 50_000_000, 0)),
    downPayment: Math.round(clampNumber(raw.downPayment, 0, 200_000_000, 0)),
    preferredTenureMonths: Math.trunc(clampNumber(raw.preferredTenureMonths ?? 60, 6, 120, 60)),
    employmentType: (EMPLOYMENT_TYPES as readonly string[]).includes(emp) ? emp : 'salaried',
    employmentYears: Math.round(clampNumber(raw.employmentYears ?? 1, 0, 60, 1) * 10) / 10,
    creditCategory: (CREDIT_CATEGORIES as readonly string[]).includes(credit) ? credit : 'good',
  };
}
