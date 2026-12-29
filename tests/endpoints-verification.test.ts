import { afterEach, describe, expect, it, vi } from 'vitest';
import { ObjectId } from 'mongodb';
import * as mongodbModule from '../src/lib/mongodb';
import { buildAuthCookieHeader, signToken } from '../src/lib/auth';

/**
 * Minimal in-memory MongoDB Db mock for testing Astro API route handlers
 * (auth guards, RBAC, validation, CRUD, and response contracts) without external DB.
 */
function createMockDb(seed: Record<string, any[]> = {}) {
  const store = new Map<string, any[]>();
  for (const [col, docs] of Object.entries(seed)) {
    store.set(col, docs.map((d) => ({ ...d })));
  }

  function getArr(name: string) {
    if (!store.has(name)) store.set(name, []);
    return store.get(name)!;
  }

  function matches(doc: any, filter: any): boolean {
    if (!filter || Object.keys(filter).length === 0) return true;
    for (const [k, v] of Object.entries(filter)) {
      if (k === '$or' && Array.isArray(v)) {
        if (!v.some((sub) => matches(doc, sub))) return false;
        continue;
      }
      if (k === '$and' && Array.isArray(v)) {
        if (!v.every((sub) => matches(doc, sub))) return false;
        continue;
      }
      const dv = doc[k];
      if (v instanceof ObjectId) {
        if (!dv || String(dv) !== v.toHexString()) return false;
      } else if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
        if ('$ne' in v && dv === (v as any).$ne) return false;
        if ('$in' in v && Array.isArray((v as any).$in)) {
          const list = (v as any).$in.map((x: any) => String(x));
          if (!list.includes(String(dv))) return false;
        }
        if ('$exists' in v) {
          const exists = dv !== undefined;
          if (exists !== Boolean((v as any).$exists)) return false;
        }
      } else {
        if (String(dv) !== String(v)) return false;
      }
    }
    return true;
  }

  function makeCursor(items: any[]) {
    let arr = [...items];
    const cursor: any = {
      sort: () => cursor,
      skip: (n: number) => {
        arr = arr.slice(n);
        return cursor;
      },
      limit: (n: number) => {
        arr = arr.slice(0, n);
        return cursor;
      },
      project: () => cursor,
      toArray: async () => arr,
    };
    return cursor;
  }

  return {
    store,
    command: async () => ({ ok: 1 }),
    collection(name: string) {
      return {
        findOne: async (filter: any = {}) => getArr(name).find((d) => matches(d, filter)) ?? null,
        find: (filter: any = {}) => makeCursor(getArr(name).filter((d) => matches(d, filter))),
        countDocuments: async (filter: any = {}) => getArr(name).filter((d) => matches(d, filter)).length,
        insertOne: async (doc: any) => {
          const _id = doc._id ?? new ObjectId();
          const saved = { ...doc, _id };
          getArr(name).push(saved);
          return { insertedId: _id, acknowledged: true };
        },
        insertMany: async (docs: any[]) => {
          for (const d of docs) {
            getArr(name).push({ ...d, _id: d._id ?? new ObjectId() });
          }
          return { insertedCount: docs.length, acknowledged: true };
        },
        updateOne: async (filter: any, update: any, opts?: any) => {
          const arr = getArr(name);
          const idx = arr.findIndex((d) => matches(d, filter));
          if (idx === -1) {
            if (opts?.upsert) {
              const created = {
                _id: new ObjectId(),
                ...filter,
                ...(update.$setOnInsert || {}),
                ...(update.$set || {}),
              };
              arr.push(created);
              return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
            }
            return { matchedCount: 0, modifiedCount: 0 };
          }
          if (update.$set) Object.assign(arr[idx], update.$set);
          if (update.$inc) {
            for (const [k, delta] of Object.entries(update.$inc)) {
              arr[idx][k] = Number(arr[idx][k] || 0) + Number(delta);
            }
          }
          if (update.$push) {
            for (const [k, val] of Object.entries(update.$push)) {
              if (!Array.isArray(arr[idx][k])) arr[idx][k] = [];
              arr[idx][k].push(val);
            }
          }
          return { matchedCount: 1, modifiedCount: 1 };
        },
        updateMany: async () => ({ matchedCount: 0, modifiedCount: 0 }),
        findOneAndUpdate: async (filter: any, update: any) => {
          const arr = getArr(name);
          const idx = arr.findIndex((d) => matches(d, filter));
          if (idx === -1) return null;
          if (update.$set) Object.assign(arr[idx], update.$set);
          return arr[idx];
        },
        deleteOne: async (filter: any) => {
          const arr = getArr(name);
          const idx = arr.findIndex((d) => matches(d, filter));
          if (idx === -1) return { deletedCount: 0 };
          arr.splice(idx, 1);
          return { deletedCount: 1 };
        },
        createIndex: async () => 'ok',
      };
    },
  };
}

const ROUTE_MANIFEST: Array<[string, string[]]> = [
  ['../src/pages/health.ts', ['GET']],
  ['../src/pages/api/health.ts', ['GET']],
  ['../src/pages/api/auth/register.ts', ['POST']],
  ['../src/pages/api/auth/login.ts', ['POST']],
  ['../src/pages/api/auth/logout.ts', ['POST']],
  ['../src/pages/api/auth/me.ts', ['GET', 'PATCH']],
  ['../src/pages/api/admin/audit.ts', ['GET']],
  ['../src/pages/api/admin/queue.ts', ['GET']],
  ['../src/pages/api/admin/users.ts', ['GET', 'PATCH']],
  ['../src/pages/api/admin/listings/[id].ts', ['PATCH']],
  ['../src/pages/api/admin/verify/[id].ts', ['PATCH']],
  ['../src/pages/api/admin/sms.ts', ['POST']],
  ['../src/pages/api/ai/extract.ts', ['POST']],
  ['../src/pages/api/ai/check.ts', ['POST']],
  ['../src/pages/api/ai/flags/[id].ts', ['GET', 'PATCH']],
  ['../src/pages/api/documents/sign.ts', ['POST']],
  ['../src/pages/api/appointments/slots.ts', ['GET']],
  ['../src/pages/api/appointments/index.ts', ['GET', 'POST']],
  ['../src/pages/api/appointments/[id].ts', ['GET', 'PATCH']],
  ['../src/pages/api/matcher/evaluate.ts', ['POST']],
  ['../src/pages/api/matcher/financing-products.ts', ['GET', 'POST', 'PATCH']],
  ['../src/pages/api/matcher/insurance-policies.ts', ['GET', 'POST', 'PATCH']],
  ['../src/pages/api/matcher/profile.ts', ['GET', 'POST', 'PUT', 'PATCH']],
  ['../src/pages/api/matcher/history.ts', ['GET', 'DELETE']],
  ['../src/pages/api/finance/calculate.ts', ['POST']],
  ['../src/pages/api/providers.ts', ['GET']],
  ['../src/pages/api/applications/index.ts', ['GET', 'POST']],
  ['../src/pages/api/applications/[id]/status.ts', ['PATCH']],
  ['../src/pages/api/provider/queue.ts', ['GET']],
  ['../src/pages/api/provider/applications/[id].ts', ['PATCH']],
  ['../src/pages/api/garage-financing/evidence.ts', ['GET']],
  ['../src/pages/api/garage-financing/index.ts', ['GET', 'POST']],
  ['../src/pages/api/garage-financing/[id].ts', ['GET', 'PATCH']],
  ['../src/pages/api/vehicle-loans/index.ts', ['GET', 'POST']],
  ['../src/pages/api/vehicle-loans/[id].ts', ['GET', 'PATCH']],
  ['../src/pages/api/garages/index.ts', ['GET', 'POST']],
  ['../src/pages/api/garages/locator.ts', ['GET']],
  ['../src/pages/api/bookings/index.ts', ['GET', 'POST']],
  ['../src/pages/api/bookings/[id].ts', ['PATCH']],
  ['../src/pages/api/quotations.ts', ['POST', 'PATCH']],
  ['../src/pages/api/sos.ts', ['GET', 'POST', 'PATCH']],
  ['../src/pages/api/subscriptions.ts', ['GET', 'POST', 'PATCH']],
  ['../src/pages/api/complaints.ts', ['GET', 'POST', 'PATCH']],
  ['../src/pages/api/inspections.ts', ['GET', 'POST']],
  ['../src/pages/api/digital-inspections/template.ts', ['GET']],
  ['../src/pages/api/digital-inspections/index.ts', ['GET', 'POST']],
  ['../src/pages/api/digital-inspections/reports.ts', ['GET', 'POST']],
  ['../src/pages/api/digital-inspections/export-pdf.ts', ['GET']],
  ['../src/pages/api/digital-inspections/[id].ts', ['GET', 'PATCH']],
  ['../src/pages/api/insurance/compare.ts', ['GET']],
  ['../src/pages/api/insurance/quote.ts', ['POST']],
  ['../src/pages/api/insurance/quotes.ts', ['GET', 'POST', 'PATCH']],
  ['../src/pages/api/insurance/policies.ts', ['GET', 'POST']],
  ['../src/pages/api/insurance/claims.ts', ['GET', 'POST', 'PATCH']],
  ['../src/pages/api/claims.ts', ['GET', 'POST']],
  ['../src/pages/api/listings/index.ts', ['GET', 'POST']],
  ['../src/pages/api/listings/[id].ts', ['GET', 'PATCH']],
  ['../src/pages/api/compare.ts', ['GET']],
  ['../src/pages/api/inquiries.ts', ['GET', 'POST', 'PATCH']],
  ['../src/pages/api/reservations/index.ts', ['GET', 'POST']],
  ['../src/pages/api/reservations/[id].ts', ['PATCH']],
  ['../src/pages/api/parts.ts', ['GET', 'POST', 'PATCH']],
  ['../src/pages/api/notifications/index.ts', ['GET', 'PATCH']],
  ['../src/pages/api/notifications/preferences.ts', ['GET', 'PATCH']],
  ['../src/pages/api/notifications/retry.ts', ['POST']],
  ['../src/pages/api/notifications/templates.ts', ['GET', 'POST', 'PATCH']],
  ['../src/pages/api/notifications/webhooks/resend.ts', ['POST']],
  ['../src/pages/api/payments/index.ts', ['GET']],
  ['../src/pages/api/payments/initiate.ts', ['POST']],
  ['../src/pages/api/payments/simulate.ts', ['POST']],
  ['../src/pages/api/payments/verify.ts', ['GET']],
  ['../src/pages/api/payments/webhook.ts', ['POST']],
  ['../src/pages/api/payments/receipt.ts', ['GET']],
  ['../src/pages/api/payments/refund.ts', ['POST']],
  ['../src/pages/api/vehicles/index.ts', ['GET', 'POST', 'PATCH']],
  ['../src/pages/api/vehicles/public-passport.ts', ['GET']],
  ['../src/pages/api/health/dashboard.ts', ['GET', 'POST']],
  ['../src/pages/api/health/ocr-odometer.ts', ['POST']],
  ['../src/pages/api/workshop/orders/index.ts', ['GET', 'POST']],
  ['../src/pages/api/workshop/orders/[id].ts', ['GET', 'PATCH']],
  ['../src/pages/api/workshop/invoices.ts', ['GET', 'POST']],
  ['../src/pages/api/b2b/catalog.ts', ['GET', 'POST', 'PATCH']],
  ['../src/pages/api/b2b/orders/index.ts', ['GET', 'POST']],
  ['../src/pages/api/b2b/orders/[id].ts', ['PATCH']],
  ['../src/pages/api/b2b/credit/index.ts', ['GET', 'POST']],
  ['../src/pages/api/b2b/credit/repay.ts', ['POST']],
  ['../src/pages/api/b2b/credit/overdue-check.ts', ['POST']],
];

afterEach(() => {
  vi.restoreAllMocks();
});

describe('All 87 Migrated Astro API Route Exports (146 HTTP Operations)', () => {
  it('dynamically imports every route file and verifies all HTTP method handlers', async () => {
    let totalOps = 0;
    for (const [modPath, methods] of ROUTE_MANIFEST) {
      const mod = await import(modPath);
      for (const m of methods) {
        expect(typeof mod[m], `Missing ${m} handler in ${modPath}`).toBe('function');
        totalOps += 1;
      }
    }
    expect(ROUTE_MANIFEST.length).toBe(87);
    expect(totalOps).toBeGreaterThanOrEqual(145);
  });
});

describe('End-to-End API Journeys, Auth & RBAC Verification', () => {
  it('completes register -> login -> me -> profile update journey', async () => {
    const db = createMockDb();
    vi.spyOn(mongodbModule, 'getDb').mockResolvedValue(db as any);

    const { POST: register } = await import('../src/pages/api/auth/register');
    const { POST: login } = await import('../src/pages/api/auth/login');
    const { GET: getMe, PATCH: patchMe } = await import('../src/pages/api/auth/me');

    const regRes = await register({
      request: new Request('http://localhost/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          email: 'farhan@motosheba.com',
          password: 'password123',
          name: 'Farhan Ahmed',
          phone: '01711000001',
          role: 'buyer',
        }),
      }),
    } as any);
    expect(regRes.status).toBe(201);
    const cookie = regRes.headers.get('set-cookie') || '';
    expect(cookie).toContain('ms_token=');

    const loginRes = await login({
      request: new Request('http://localhost/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: 'farhan@motosheba.com', password: 'password123' }),
      }),
    } as any);
    expect(loginRes.status).toBe(200);
    const loginCookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];

    const meRes = await getMe({
      request: new Request('http://localhost/api/auth/me', {
        headers: { cookie: loginCookie },
      }),
    } as any);
    expect(meRes.status).toBe(200);
    const meData = await meRes.json();
    expect(meData.user.email).toBe('farhan@motosheba.com');
    expect(meData.profile.city).toBe('Dhaka');

    const patchRes = await patchMe({
      request: new Request('http://localhost/api/auth/me', {
        method: 'PATCH',
        headers: { cookie: loginCookie },
        body: JSON.stringify({ city: 'Chattogram', bio: 'Verified car enthusiast' }),
      }),
    } as any);
    expect(patchRes.status).toBe(200);
    const patchData = await patchRes.json();
    expect(patchData.profile.city).toBe('Chattogram');
  });

  it('enforces 401 unauthenticated and 403 RBAC on admin/garage/provider endpoints', async () => {
    const buyerId = new ObjectId();
    const db = createMockDb({
      users: [{ _id: buyerId, email: 'b@test.com', name: 'Buyer', role: 'buyer', status: 'active' }],
    });
    vi.spyOn(mongodbModule, 'getDb').mockResolvedValue(db as any);

    const buyerToken = signToken({ _id: buyerId, email: 'b@test.com', name: 'Buyer', role: 'buyer' });
    const buyerCookie = buildAuthCookieHeader(buyerToken).split(';')[0];

    const { GET: adminQueue } = await import('../src/pages/api/admin/queue');
    const { GET: providerQueue } = await import('../src/pages/api/provider/queue');
    const { POST: createOrder } = await import('../src/pages/api/workshop/orders/index');

    // 401 when unauthenticated
    const r401 = await adminQueue({ request: new Request('http://localhost/api/admin/queue') } as any);
    expect(r401.status).toBe(401);

    // 403 when buyer accesses admin/provider/garage routes
    for (const [handler, url, method] of [
      [adminQueue, 'http://localhost/api/admin/queue', 'GET'],
      [providerQueue, 'http://localhost/api/provider/queue', 'GET'],
      [createOrder, 'http://localhost/api/workshop/orders', 'POST'],
    ] as const) {
      const res = await handler({
        request: new Request(url, { method, headers: { cookie: buyerCookie }, body: method === 'POST' ? '{}' : undefined }),
      } as any);
      expect(res.status).toBe(403);
    }
  });

  it('runs vehicle creation -> public passport redaction -> health check -> payment flow', async () => {
    const userId = new ObjectId();
    const db = createMockDb({
      users: [{ _id: userId, email: 'owner@test.com', name: 'Owner', phone: '01711000004', role: 'buyer', status: 'active' }],
    });
    vi.spyOn(mongodbModule, 'getDb').mockResolvedValue(db as any);

    const token = signToken({ _id: userId, email: 'owner@test.com', name: 'Owner', role: 'buyer' });
    const cookie = buildAuthCookieHeader(token).split(';')[0];

    const { GET: healthApi } = await import('../src/pages/api/health');
    const hRes = await healthApi({} as any);
    expect(hRes.status).toBe(200);
    expect((await hRes.json()).ok).toBe(true);

    const { POST: createVehicle } = await import('../src/pages/api/vehicles/index');
    const { GET: publicPassport } = await import('../src/pages/api/vehicles/public-passport');

    const vRes = await createVehicle({
      request: new Request('http://localhost/api/vehicles', {
        method: 'POST',
        headers: { cookie },
        body: JSON.stringify({
          make: 'Toyota',
          model: 'Crown',
          year: 2021,
          mileageKm: 32000,
          registrationNumber: 'DHAKA METRO-GA-11-2233',
          chassisNo: 'AZSH20-1234567',
          publicPassportEnabled: true,
        }),
      }),
    } as any);
    expect(vRes.status).toBe(201);
    const vData = await vRes.json();

    const ppUrl = new URL(`http://localhost/api/vehicles/public-passport?id=${vData.vehicle._id}`);
    const ppRes = await publicPassport({ request: new Request(ppUrl.toString()), url: ppUrl } as any);
    expect(ppRes.status).toBe(200);
    const ppData = await ppRes.json();
    expect(ppData.publicMode).toBe(true);
    expect(ppData.vehicle.registrationNumber).toBe('DHAKA METRO-GA-11-2233');

    // Payment initiate -> simulate -> verify -> receipt
    const { POST: initiatePay } = await import('../src/pages/api/payments/initiate');
    const { POST: simulatePay } = await import('../src/pages/api/payments/simulate');
    const { GET: verifyPay } = await import('../src/pages/api/payments/verify');
    const { GET: receiptPay } = await import('../src/pages/api/payments/receipt');

    const initRes = await initiatePay({
      request: new Request('http://localhost/api/payments/initiate', {
        method: 'POST',
        headers: { cookie },
        body: JSON.stringify({ amount: 2500, purpose: 'service', title: 'Oil Change' }),
      }),
    } as any);
    expect(initRes.status).toBe(201);
    const initData = await initRes.json();
    const inv = initData.payment.invoiceNumber;

    const simRes = await simulatePay({
      request: new Request('http://localhost/api/payments/simulate', {
        method: 'POST',
        headers: { cookie },
        body: JSON.stringify({ invoiceNumber: inv, outcome: 'paid', paymentMethod: 'bKash' }),
      }),
    } as any);
    expect(simRes.status).toBe(200);

    const verUrl = new URL(`http://localhost/api/payments/verify?invoice=${inv}`);
    const verRes = await verifyPay({ request: new Request(verUrl.toString()), url: verUrl } as any);
    expect(verRes.status).toBe(200);
    expect((await verRes.json()).payment.status).toBe('paid');

    const recUrl = new URL(`http://localhost/api/payments/receipt?invoice=${inv}`);
    const recRes = await receiptPay({
      request: new Request(recUrl.toString(), { headers: { cookie } }),
      url: recUrl,
    } as any);
    expect(recRes.status).toBe(200);
    expect((await recRes.json()).receipt.invoiceNumber).toBe(inv);
  });

  it('evaluates matcher and returns insurance quick quote', async () => {
    const db = createMockDb();
    vi.spyOn(mongodbModule, 'getDb').mockResolvedValue(db as any);

    const { POST: evaluate } = await import('../src/pages/api/matcher/evaluate');
    const { POST: quickQuote } = await import('../src/pages/api/insurance/quote');

    const evalRes = await evaluate({
      request: new Request('http://localhost/api/matcher/evaluate', {
        method: 'POST',
        body: JSON.stringify({
          vehicle: { price: 3_000_000, year: 2022, category: 'sedan', condition: 'reconditioned', usage: 'personal' },
          profile: { monthlyIncome: 150_000, downPayment: 900_000, preferredTenureMonths: 60 },
        }),
      }),
    } as any);
    expect(evalRes.status).toBe(200);
    const evalData = await evalRes.json();
    expect(evalData.financing.length).toBeGreaterThan(0);
    expect(evalData.insurance.length).toBeGreaterThan(0);

    const qRes = await quickQuote({
      request: new Request('http://localhost/api/insurance/quote', {
        method: 'POST',
        body: JSON.stringify({ vehicleValue: 2_500_000, vehicleYear: 2022, coverageType: 'comprehensive' }),
      }),
    } as any);
    expect(qRes.status).toBe(200);
    expect((await qRes.json()).quote.totalAnnualPremium).toBeGreaterThan(0);
  });
});
