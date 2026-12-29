import { describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

import { config } from '../src/lib/config';
import {
  buildAuthCookieHeader,
  buildClearAuthCookieHeader,
  decodeToken,
  extractTokenFromRequest,
  hashPassword,
  JWT_ALGORITHM,
  signToken,
  verifyPassword,
} from '../src/lib/auth';
import { normalizeBdPhone, sendSms } from '../src/lib/integrations/bulksmsbd';
import { buildEventPayload, createCalendarEvent, deleteCalendarEvent } from '../src/lib/integrations/google-calendar';
import { buildDirectionsUrl, geocodeLocation, haversineKm } from '../src/lib/integrations/google-maps';
import {
  getPaystationConfig,
  initiatePaystationPayment,
  refundPaystationTransaction,
  verifyPaystationTransaction,
} from '../src/lib/integrations/paystation';
import { sendEmail, verifyResendWebhookSignature } from '../src/lib/integrations/resend';
import { extractScannedDocument, parseVehicleDocument } from '../src/lib/domain/document-parser';
import {
  calculateEmi,
  evaluateFinancingProduct,
  evaluateInsurancePolicy,
  SAMPLE_FINANCING_PRODUCTS,
  SAMPLE_INSURANCE_POLICIES,
} from '../src/lib/domain/matcher-engine';
import { generateInspectionPdfBytes } from '../src/lib/domain/pdf-export';
import {
  compareInspections,
  computeInspectionSummary,
  createInitialResponses,
  INSPECTION_TEMPLATE_150,
} from '../src/lib/domain/template-150';
import { computeVehicleHealth } from '../src/lib/domain/predictive';
import { evaluateCreditMetrics } from '../src/lib/domain/b2b-credit';

import { POST as financeCalculatePost } from '../src/pages/api/finance/calculate';
import { POST as authLogoutPost } from '../src/pages/api/auth/logout';
import { GET as subscriptionsGet } from '../src/pages/api/subscriptions';
import { GET as authMeGet } from '../src/pages/api/auth/me';

describe('Auth & Security', () => {
  it('hashes and verifies passwords including $2a$10$ bcryptjs format', () => {
    const hashed = hashPassword('demo1234');
    expect(verifyPassword('demo1234', hashed)).toBe(true);
    expect(verifyPassword('wrongpass', hashed)).toBe(false);
    const legacyHash = bcrypt.hashSync('demo1234', bcrypt.genSaltSync(10));
    expect(legacyHash.startsWith('$2')).toBe(true);
    expect(verifyPassword('demo1234', legacyHash)).toBe(true);
  });

  it('signs and decodes HS256 JWT tokens with matching claims and cookies', () => {
    const user = {
      _id: '65f1a2b3c4d5e6f7a8b9c0d1',
      email: 'buyer@motosheba.com',
      name: 'Farhan',
      role: 'buyer',
    };
    const token = signToken(user);
    const decoded = decodeToken(token);
    expect(decoded).not.toBeNull();
    expect(decoded?.id).toBe('65f1a2b3c4d5e6f7a8b9c0d1');
    expect(decoded?.email).toBe('buyer@motosheba.com');
    expect(decoded?.role).toBe('buyer');

    const raw = jwt.verify(token, config.JWT_SECRET, { algorithms: [JWT_ALGORITHM] }) as jwt.JwtPayload;
    expect(raw.sub).toBe('65f1a2b3c4d5e6f7a8b9c0d1');
    expect(decodeToken('invalid.token.value')).toBeNull();

    const cookieHeader = buildAuthCookieHeader(token);
    expect(cookieHeader).toContain('ms_token=');
    expect(cookieHeader).toContain('HttpOnly');
    expect(cookieHeader).toContain('SameSite=Lax');

    const reqFromCookie = new Request('http://localhost:4321/api/auth/me', {
      headers: { cookie: `ms_token=${encodeURIComponent(token)}` },
    });
    expect(extractTokenFromRequest(reqFromCookie)).toBe(token);

    const reqFromBearer = new Request('http://localhost:4321/api/auth/me', {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(extractTokenFromRequest(reqFromBearer)).toBe(token);
    expect(buildClearAuthCookieHeader()).toContain('Max-Age=0');
  });
});

describe('Third-Party Integrations', () => {
  it('simulates Resend email in development and verifies Svix webhook HMAC signature', async () => {
    const res = await sendEmail({
      to: 'buyer@motosheba.com',
      subject: 'Test Confirmation',
      text: 'Booking confirmed.',
    });
    expect(res.ok).toBe(true);
    expect(res.simulated).toBe(true);
    expect(res.provider).toBe('resend_local_simulation');

    const bad = await sendEmail({ to: 'not-an-email', subject: 'Bad', text: 'Hi' });
    expect(bad.ok).toBe(false);

    const rawSecret = Buffer.from('super_secret_key_32bytes_1234567').toString('base64');
    const whSecret = `whsec_${rawSecret}`;
    const svixId = 'msg_12345';
    const svixTs = String(Math.floor(Date.now() / 1000));
    const payload = Buffer.from('{"type":"email.delivered","data":{"email_id":"re_msg_999"}}');
    const signed = Buffer.concat([Buffer.from(`${svixId}.${svixTs}.`), payload]);
    const sig = crypto
      .createHmac('sha256', Buffer.from(rawSecret, 'base64'))
      .update(signed)
      .digest('base64');

    expect(verifyResendWebhookSignature(payload, svixId, svixTs, `v1,${sig}`, whSecret)).toBe(true);
    expect(verifyResendWebhookSignature(payload, svixId, svixTs, 'v1,bad_sig', whSecret)).toBe(false);
  });

  it('normalizes Bangladesh phone numbers and simulates BulkBDSMS', async () => {
    expect(normalizeBdPhone('01711000001')).toBe('8801711000001');
    expect(normalizeBdPhone('+880 1711-000001')).toBe('8801711000001');
    expect(normalizeBdPhone('12345')).toBeNull();

    const res = await sendSms('01711000004', 'Test MotoSheba SMS');
    expect(res.ok).toBe(true);
    expect(res.simulated).toBe(true);
    expect(res.code).toBe(202);
  });

  it('enforces PayStation sandbox safety and simulator flow', async () => {
    const cfg = getPaystationConfig();
    expect(cfg.baseUrl).toContain('sandbox');
    expect(cfg.mode).toBe('local_sandbox_simulator');

    const initRes = await initiatePaystationPayment({
      invoiceNumber: 'MS-TEST-001',
      amount: 1500,
      custName: 'Farhan',
      custPhone: '01711000004',
      custEmail: 'buyer@motosheba.com',
    });
    expect(initRes.ok).toBe(true);
    expect(initRes.paymentUrl).toContain('/payment-sandbox?invoice=MS-TEST-001');

    const ver = await verifyPaystationTransaction('MS-TEST-001');
    expect(ver.verifiedRemotely).toBe(false);

    const ref = await refundPaystationTransaction({ invoiceNumber: 'MS-TEST-001', refundAmount: 1500 });
    expect(ref.ok).toBe(true);
    expect(ref.status).toBe('refunded');
  });

  it('handles Google Calendar mock adapter and Google Maps BD gazetteer', async () => {
    const appt = {
      referenceCode: 'APT-001',
      date: '2026-12-20',
      startTime: '10:00',
      endTime: '11:00',
      serviceName: 'Oil Change',
      vehicleInfo: 'Toyota Crown',
    };
    const payload = buildEventPayload(appt, { name: 'Precision MotoCare', address: 'Gulshan, Dhaka' });
    expect(payload.start.timeZone).toBe('Asia/Dhaka');
    expect(payload.start.dateTime).toContain('+06:00');

    const created = await createCalendarEvent(appt);
    expect(created.ok).toBe(true);
    expect(created.mode).toBe('mock_sandbox_adapter');
    expect(String(created.externalEventId)).toMatch(/^gcal_mock_/);

    const deleted = await deleteCalendarEvent(created.externalEventId);
    expect(deleted.syncStatus).toBe('cancelled_synced');

    const dist = haversineKm(23.7925, 90.4078, 23.7461, 90.3742);
    expect(dist).toBeGreaterThan(5.0);
    expect(dist).toBeLessThan(7.0);

    const geo = await geocodeLocation('Gulshan');
    expect(geo?.source).toBe('local_bd_gazetteer');
    expect(buildDirectionsUrl(23.7925, 90.4078, 23.8103, 90.4125)).toContain('destination=23.7925,90.4078');
  });
});

describe('Domain Engines', () => {
  it('computes 150-point inspection summary, diff, and valid PDF binary', async () => {
    expect(INSPECTION_TEMPLATE_150.totalPoints).toBe(150);
    expect(INSPECTION_TEMPLATE_150.categories).toHaveLength(12);
    const responses = createInitialResponses();
    for (let i = 0; i < 100; i++) responses[i].status = 'Passed';
    responses[100].status = 'Major Issue';
    responses[100].notes = 'Front shock absorber leak';

    const summary = computeInspectionSummary(responses);
    expect(summary.passedCount).toBe(100);
    expect(summary.majorIssueCount).toBe(1);
    expect(summary.criticalFindingsCount).toBeGreaterThanOrEqual(1);

    const diff = compareInspections(
      { _id: '1', mileageKm: 30000, responses: createInitialResponses() },
      { _id: '2', mileageKm: 35000, responses }
    );
    expect(diff.mileageDeltaKm).toBe(5000);
    expect(diff.changedItemsCount).toBe(101);

    const pdfBytes = await generateInspectionPdfBytes({
      inspection: {
        referenceCode: 'MS-INSP-TEST',
        inspectionDate: '2026-12-14',
        mileageKm: 35000,
        inspectorName: 'Kamrul Hasan',
        responses,
        summary,
      },
      vehicle: {
        year: 2021,
        make: 'Toyota',
        model: 'Crown',
        registrationNumber: 'DHAKA METRO-GA-11-2233',
      },
    });
    expect(Buffer.from(pdfBytes.slice(0, 5)).toString('ascii')).toBe('%PDF-');
    expect(pdfBytes.length).toBeGreaterThan(1500);
  });

  it('computes predictive vehicle health and B2B credit metrics', () => {
    const health = computeVehicleHealth(
      { make: 'Toyota', model: 'Crown', mileageKm: 42000 },
      { currentKm: 42000, lastOilChangeKm: 35000, dhakaTraffic: true }
    );
    expect(health.trafficFactor).toBe(0.82);
    expect(health.healthScore).toBeGreaterThanOrEqual(15);
    expect(health.healthScore).toBeLessThanOrEqual(100);
    expect(health.tasks.some((t) => t.key === 'engineOil' && t.status === 'overdue')).toBe(true);

    const starter = evaluateCreditMetrics({
      kycVerified: true,
      tenureDays: 90,
      paidInvoices30d: 18,
      volume30d: 120_000,
      volume90d: 360_000,
      totalCreditPos: 0,
      onTimeRepayments: 0,
      overdueCount: 0,
      openComplaints: 0,
    });
    expect(starter.tier).toBe('starter');
    expect(starter.status).toBe('active');

    const frozen = evaluateCreditMetrics({
      kycVerified: true,
      tenureDays: 180,
      paidInvoices30d: 25,
      volume30d: 300_000,
      volume90d: 900_000,
      totalCreditPos: 4,
      onTimeRepayments: 3,
      overdueCount: 1,
      openComplaints: 0,
    });
    expect(frozen.status).toBe('frozen_overdue');
  });

  it('evaluates financing products and insurance policies', () => {
    const emi = calculateEmi(1_500_000, 11.5, 60, 1.0);
    expect(emi.monthlyEmi).toBeGreaterThan(30_000);
    expect(emi.processingFee).toBe(15_000);

    const veh = { price: 3_000_000, year: 2022, category: 'sedan', condition: 'reconditioned', usage: 'personal' };
    const prof = {
      monthlyIncome: 150_000,
      existingMonthlyDebt: 10_000,
      downPayment: 900_000,
      preferredTenureMonths: 60,
      employmentType: 'salaried',
      employmentYears: 4,
    };
    const fin = evaluateFinancingProduct(SAMPLE_FINANCING_PRODUCTS[0], veh, prof);
    expect(fin.status).toBe('Eligible');
    expect(fin.score).toBeGreaterThanOrEqual(80);

    const ins = evaluateInsurancePolicy(SAMPLE_INSURANCE_POLICIES[0], veh, {
      coverageType: 'comprehensive',
      claimFreeYears: 2,
    });
    expect(ins.status).toBe('Eligible');
    expect(ins.premium.ncbDiscountPct).toBe(10);
  });

  it('parses bilingual Bengali + English BRTA documents', () => {
    const raw =
      'Registration No: DHAKA METRO-GA-১২-৩৪৫৬\nChassis No: NZE161-9988776\nOwner Name: Farhan Ahmed\nExpiry Date: 2027-06-30';
    const parsed = parseVehicleDocument('registration_certificate', raw);
    expect(parsed.extracted.registrationNo).toBe('DHAKA METRO-GA-12-3456');
    expect(parsed.extracted.chassisNo).toBe('NZE161-9988776');
    expect(parsed.extracted.ownerName).toBe('Farhan Ahmed');
    expect(parsed.extracted.expiryDate).toBe('2027-06-30');

    expect(() =>
      extractScannedDocument({ documentType: 'tax_token', consent: false, ocrText: 'Reg: ABC' })
    ).toThrow(/consent/i);
  });
});

describe('Astro API Endpoints & Route Coverage', () => {
  it('serves POST /api/finance/calculate deterministically', async () => {
    const req = new Request('http://localhost:4321/api/finance/calculate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vehiclePrice: 2_000_000,
        downPayment: 400_000,
        annualRatePct: 11.5,
        termMonths: 60,
      }),
    });
    const res = await financeCalculatePost({ request: req } as any);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.monthlyEmi).toBeGreaterThan(0);
    expect(data.principal).toBe(1_600_000);
  });

  it('serves POST /api/auth/logout with Set-Cookie clear header', async () => {
    const res = await authLogoutPost({} as any);
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(await res.json()).toEqual({ ok: true });
  });

  it('serves public GET /api/subscriptions?plansOnly=true without DB', async () => {
    const url = new URL('http://localhost:4321/api/subscriptions?plansOnly=true');
    const req = new Request(url.toString());
    const res = await subscriptionsGet({ request: req, url } as any);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.plans).toHaveLength(3);
  });

  it('returns 401 with {error, detail} on unauthenticated GET /api/auth/me', async () => {
    vi.spyOn(await import('../src/lib/mongodb'), 'getDb').mockResolvedValue({} as any);
    const req = new Request('http://localhost:4321/api/auth/me');
    const res = await authMeGet({ request: req } as any);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe('Authentication required');
    expect(body.detail).toBe('Authentication required');
    vi.restoreAllMocks();
  });

  it('contains all required migrated Astro API route files on disk', () => {
    const requiredRoutes = [
      'src/pages/health.ts',
      'src/pages/api/health.ts',
      'src/pages/api/auth/register.ts',
      'src/pages/api/auth/login.ts',
      'src/pages/api/auth/logout.ts',
      'src/pages/api/auth/me.ts',
      'src/pages/api/admin/audit.ts',
      'src/pages/api/admin/queue.ts',
      'src/pages/api/admin/users.ts',
      'src/pages/api/admin/listings/[id].ts',
      'src/pages/api/admin/verify/[id].ts',
      'src/pages/api/admin/sms.ts',
      'src/pages/api/ai/extract.ts',
      'src/pages/api/ai/check.ts',
      'src/pages/api/ai/flags/[id].ts',
      'src/pages/api/documents/sign.ts',
      'src/pages/api/appointments/slots.ts',
      'src/pages/api/appointments/index.ts',
      'src/pages/api/appointments/[id].ts',
      'src/pages/api/matcher/evaluate.ts',
      'src/pages/api/matcher/financing-products.ts',
      'src/pages/api/matcher/insurance-policies.ts',
      'src/pages/api/matcher/profile.ts',
      'src/pages/api/matcher/history.ts',
      'src/pages/api/finance/calculate.ts',
      'src/pages/api/providers.ts',
      'src/pages/api/applications/index.ts',
      'src/pages/api/applications/[id]/status.ts',
      'src/pages/api/provider/queue.ts',
      'src/pages/api/provider/applications/[id].ts',
      'src/pages/api/garage-financing/evidence.ts',
      'src/pages/api/garage-financing/index.ts',
      'src/pages/api/garage-financing/[id].ts',
      'src/pages/api/vehicle-loans/index.ts',
      'src/pages/api/vehicle-loans/[id].ts',
      'src/pages/api/garages/index.ts',
      'src/pages/api/garages/locator.ts',
      'src/pages/api/bookings/index.ts',
      'src/pages/api/bookings/[id].ts',
      'src/pages/api/quotations.ts',
      'src/pages/api/sos.ts',
      'src/pages/api/subscriptions.ts',
      'src/pages/api/complaints.ts',
      'src/pages/api/inspections.ts',
      'src/pages/api/digital-inspections/template.ts',
      'src/pages/api/digital-inspections/index.ts',
      'src/pages/api/digital-inspections/reports.ts',
      'src/pages/api/digital-inspections/export-pdf.ts',
      'src/pages/api/digital-inspections/[id].ts',
      'src/pages/api/insurance/compare.ts',
      'src/pages/api/insurance/quote.ts',
      'src/pages/api/insurance/quotes.ts',
      'src/pages/api/insurance/policies.ts',
      'src/pages/api/insurance/claims.ts',
      'src/pages/api/claims.ts',
      'src/pages/api/listings/index.ts',
      'src/pages/api/listings/[id].ts',
      'src/pages/api/compare.ts',
      'src/pages/api/inquiries.ts',
      'src/pages/api/reservations/index.ts',
      'src/pages/api/reservations/[id].ts',
      'src/pages/api/parts.ts',
      'src/pages/api/notifications/index.ts',
      'src/pages/api/notifications/preferences.ts',
      'src/pages/api/notifications/retry.ts',
      'src/pages/api/notifications/templates.ts',
      'src/pages/api/notifications/webhooks/resend.ts',
      'src/pages/api/payments/index.ts',
      'src/pages/api/payments/initiate.ts',
      'src/pages/api/payments/simulate.ts',
      'src/pages/api/payments/verify.ts',
      'src/pages/api/payments/webhook.ts',
      'src/pages/api/payments/receipt.ts',
      'src/pages/api/payments/refund.ts',
      'src/pages/api/vehicles/index.ts',
      'src/pages/api/vehicles/public-passport.ts',
      'src/pages/api/health/dashboard.ts',
      'src/pages/api/health/ocr-odometer.ts',
      'src/pages/api/workshop/orders/index.ts',
      'src/pages/api/workshop/orders/[id].ts',
      'src/pages/api/workshop/invoices.ts',
      'src/pages/api/b2b/catalog.ts',
      'src/pages/api/b2b/orders/index.ts',
      'src/pages/api/b2b/orders/[id].ts',
      'src/pages/api/b2b/credit/index.ts',
      'src/pages/api/b2b/credit/repay.ts',
      'src/pages/api/b2b/credit/overdue-check.ts',
    ];

    const missing = requiredRoutes.filter((rel) => !fs.existsSync(path.resolve(process.cwd(), rel)));
    expect(missing).toEqual([]);
  });
});
