import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../lib/api-response';
import { getOptionalUser, requireAuth, writeAuditLog } from '../../lib/auth';
import { getDb } from '../../lib/mongodb';
import { toObjectId, utcNow } from '../../lib/serializers';
import { sanitize } from '../../lib/validation';

export const SUBSCRIPTION_PLANS = [
  {
    code: 'BASIC_WASH',
    name: 'Essential Monthly Wash',
    priceBdt: 1800,
    washesPerMonth: 4,
    features: ['4 exterior foam washes', 'Interior vacuuming', 'Dashboard polish'],
  },
  {
    code: 'PREMIUM_CARE',
    name: 'Executive Care & Detailing',
    priceBdt: 3500,
    washesPerMonth: 8,
    features: [
      '8 full exterior & interior washes',
      'Wax protection',
      'Engine bay wipe',
      'Priority doorstep slot',
    ],
  },
  {
    code: 'FLEET_PRO',
    name: 'Family / 2-Car Unlimited',
    priceBdt: 5800,
    washesPerMonth: 12,
    features: ['Covers up to 2 vehicles', '12 washes/month', 'Quarterly ceramic topper'],
  },
];

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const url = new URL(request.url);
    const plansOnly = url.searchParams.get('plansOnly');
    if (plansOnly === 'true') {
      return jsonResponse({ plans: SUBSCRIPTION_PLANS });
    }

    const db = await getDb();
    const user = await getOptionalUser(request, db);
    if (!user) {
      throw new AppError(401, 'Authentication required');
    }

    const filt = user.role === 'admin' ? {} : { userId: user.id };
    const items = await db
      .collection('subscriptions')
      .find(filt)
      .sort({ createdAt: -1 })
      .limit(50)
      .toArray();

    return jsonResponse({ plans: SUBSCRIPTION_PLANS, items });
  });

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);

    const planCode = sanitize(body.planCode, 40);
    const plan = SUBSCRIPTION_PLANS.find((p) => p.code === planCode);
    if (!plan) {
      throw new AppError(400, 'Invalid subscription planCode');
    }

    const now = utcNow();
    const nextBillingDate = new Date(now.getTime() + 30 * 86_400_000).toISOString().slice(0, 10);
    const doc: Record<string, any> = {
      userId: user.id,
      userName: user.name || '',
      planCode: plan.code,
      planName: plan.name,
      priceBdt: plan.priceBdt,
      washesPerMonth: plan.washesPerMonth,
      vehicleLabel: sanitize(body.vehicleLabel, 120) || 'My Vehicle',
      address: sanitize(body.address, 240),
      preferredDay: sanitize(body.preferredDay, 30) || 'Friday',
      status: 'active',
      nextBillingDate,
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('subscriptions').insertOne(doc);
    doc._id = ins.insertedId;

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'subscription.create',
      targetId: ins.insertedId.toHexString(),
      targetType: 'subscription',
    });

    return jsonResponse({ item: doc }, 201);
  });

export const PATCH: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const body = await readJsonBody(request);

    const sid = toObjectId(body.id);
    const newStatus = sanitize(body.status, 20);
    if (!sid || !['active', 'paused', 'cancelled'].includes(newStatus)) {
      throw new AppError(400, 'Valid id and status (active|paused|cancelled) are required');
    }

    const sub = await db.collection('subscriptions').findOne({ _id: sid });
    if (!sub) {
      throw new AppError(404, 'Subscription not found');
    }
    if (sub.userId !== user.id && user.role !== 'admin') {
      throw new AppError(403, 'Forbidden');
    }

    await db
      .collection('subscriptions')
      .updateOne({ _id: sid }, { $set: { status: newStatus, updatedAt: utcNow() } });

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'subscription.update',
      targetId: sid.toHexString(),
      targetType: 'subscription',
      details: { status: newStatus },
    });

    return jsonResponse({ ok: true, status: newStatus });
  });
