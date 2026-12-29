// src/lib/validation.ts — Input sanitization, clamping, loan & insurance calculators

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(email: unknown): boolean {
  return EMAIL_RE.test(String(email ?? '').trim().toLowerCase());
}

export function sanitize(val: unknown, maxLen = 500): string {
  if (val === null || val === undefined) return '';
  return String(val).trim().slice(0, maxLen);
}

export function clampNumber(val: unknown, minVal: number, maxVal: number, fallback = 0): number {
  const num = Number(val);
  if (val === null || val === undefined || val === '' || !Number.isFinite(num)) {
    return fallback;
  }
  return Math.min(maxVal, Math.max(minVal, num));
}

export function calculateLoan(
  vehiclePrice: unknown,
  downPayment: unknown = 0,
  annualRatePct: unknown = 11.5,
  termMonths: unknown = 60,
  processingFeePct: unknown = 1.0
) {
  const price = clampNumber(vehiclePrice, 50_000, 500_000_000, 1_500_000);
  const dp = clampNumber(downPayment, 0, price * 0.9, 0);
  const rate = clampNumber(annualRatePct, 0, 40, 11.5);
  const months = Math.round(clampNumber(termMonths, 6, 120, 60));
  const feePct = clampNumber(processingFeePct, 0, 10, 1.0);

  const principal = Math.max(0, price - dp);
  const r = rate / 100 / 12;
  let emi: number;
  if (r === 0) {
    emi = principal / months;
  } else {
    const factor = Math.pow(1 + r, months);
    emi = (principal * r * factor) / (factor - 1);
  }

  const totalPayable = emi * months;
  const totalInterest = totalPayable - principal;
  const processingFee = (principal * feePct) / 100;

  return {
    vehiclePrice: Math.round(price),
    downPayment: Math.round(dp),
    principal: Math.round(principal),
    annualRatePct: rate,
    termMonths: months,
    monthlyEmi: Math.round(emi),
    totalInterest: Math.round(totalInterest),
    processingFee: Math.round(processingFee),
    totalPayable: Math.round(totalPayable + processingFee),
  };
}

export function calculateInsuranceQuote(
  vehicleValue: unknown,
  vehicleYear: unknown = 2022,
  coverageType = 'comprehensive',
  engineCc: unknown = 1500,
  claimFreeYears: unknown = 0
) {
  const val = clampNumber(vehicleValue, 100_000, 500_000_000, 2_000_000);
  const currentYear = new Date().getUTCFullYear();
  const year = Math.round(clampNumber(vehicleYear, 1990, currentYear + 1, 2022));
  const age = Math.max(0, currentYear - year);
  const cc = Math.round(clampNumber(engineCc, 50, 8000, 1500));
  const ncbYears = Math.round(clampNumber(claimFreeYears, 0, 5, 0));

  let baseRate = 0.021;
  if (coverageType === 'third-party') baseRate = 0.0045;
  else if (coverageType === 'zero-dep') baseRate = 0.0265;

  const ageLoading = Math.min(0.6, age * 0.05);
  const ccLoading = cc > 2000 ? 4500 : cc > 1500 ? 2200 : 1200;
  const gross = val * baseRate * (1 + ageLoading) + ccLoading;
  const ncbDiscountPct = Math.min(25, ncbYears * 5);
  const netPremium = Math.max(3500, gross * (1 - ncbDiscountPct / 100));
  const vat = netPremium * 0.15;
  const stampDuty = 500;
  const totalAnnual = netPremium + vat + stampDuty;

  return {
    vehicleValue: Math.round(val),
    vehicleYear: year,
    coverageType,
    engineCc: cc,
    ncbDiscountPct,
    netPremium: Math.round(netPremium),
    vat15Pct: Math.round(vat),
    stampDuty,
    totalAnnualPremium: Math.round(totalAnnual),
    monthlyEquivalent: Math.round(totalAnnual / 12),
  };
}
