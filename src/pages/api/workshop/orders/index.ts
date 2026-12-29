// src/pages/api/workshop/orders/index.ts — GET list & POST create repair orders
import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../../lib/api-response';
import {
  assertGarageAccess,
  getAccessibleGarageIds,
  requireAuth,
  requireRoles,
  writeAuditLog,
} from '../../../../lib/auth';
import {
  REPAIR_ORDER_STAGES,
  formatUtcYyyyMmDd,
  randomHex,
  sanitizeOrderForCustomer,
} from '../../../../lib/domain/workshop-helpers';
import { getDb } from '../../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../../lib/serializers';
import { clampNumber, sanitize } from '../../../../lib/validation';

export const GET: APIRoute = async ({ request, url }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);

    const garageId = url.searchParams.get('garageId');
    const status = url.searchParams.get('status');
    const page = url.searchParams.get('page');
    const limit = url.searchParams.get('limit');

    const filt: Record<string, any> = {};
    let isCustomerView = false;

    if (user.role === 'admin') {
      if (garageId) {
        filt.garageId = sanitize(garageId, 60);
      }
    } else if (user.role === 'garage' || user.role === 'mechanic') {
      const gids = await getAccessibleGarageIds(db, user);
      if (garageId) {
        if (!gids.includes(garageId)) {
          throw new AppError(403, 'Forbidden for this garage');
        }
        filt.garageId = garageId;
      } else {
        filt.garageId = { $in: gids };
      }
    } else {
      filt.customerId = user.id;
      isCustomerView = true;
    }

    if (status) {
      filt.status = sanitize(status, 40);
    }

    const pageNum = Math.trunc(clampNumber(page, 1, 500, 1));
    const limitNum = Math.trunc(clampNumber(limit, 1, 100, 20));
    const total = await db.collection('repairOrders').countDocuments(filt);
    let items: Record<string, any>[] = await db
      .collection('repairOrders')
      .find(filt)
      .sort({ createdAt: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum)
      .toArray();

    if (isCustomerView) {
      items = items.map(sanitizeOrderForCustomer);
    }

    return jsonResponse({
      stages: REPAIR_ORDER_STAGES,
      items,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        pages: Math.max(1, Math.ceil(total / limitNum)),
      },
    });
  });

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['garage', 'admin']);
    const body = await readJsonBody(request);

    let gidStr = sanitize(body.garageId, 60);
    if (!gidStr) {
      const gids = await getAccessibleGarageIds(db, user);
      gidStr = gids[0] ?? '';
    }
    const gid = toObjectId(gidStr);
    if (!gid || !(await assertGarageAccess(db, user, gid.toHexString()))) {
      throw new AppError(403, 'Valid garageId with access is required');
    }

    const garage = await db.collection('garages').findOne({ _id: gid });
    if (!garage) {
      throw new AppError(404, 'Garage not found');
    }

    const now = utcNow();
    const orderNumber = `RO-${formatUtcYyyyMmDd(now)}-${randomHex(2)}`;
    const doc: Record<string, any> = {
      orderNumber,
      appointmentId: sanitize(body.appointmentId, 60) || null,
      garageId: gid.toHexString(),
      garageName: garage.name || '',
      customerId: sanitize(body.customerId, 60) || null,
      customerName: sanitize(body.customerName, 120) || 'Walk-in Customer',
      customerPhone: sanitize(body.customerPhone, 30),
      customerEmail: sanitize(body.customerEmail, 140),
      vehicleId: sanitize(body.vehicleId, 60) || null,
      vehicleInfo: sanitize(body.vehicleInfo, 160) || 'Vehicle',
      serviceName: sanitize(body.serviceName, 120) || 'General Repair',
      bayId: sanitize(body.bayId, 60) || null,
      bayName: sanitize(body.bayName, 80),
      assignedMechanicId: sanitize(body.assignedMechanicId, 60) || null,
      assignedMechanicName: sanitize(body.assignedMechanicName, 120),
      status: 'Pending',
      estimatedTotal: Math.round(clampNumber(body.estimatedTotal, 0, 10_000_000, 0)),
      internalNotes: [],
      recommendations: [],
      statusHistory: [
        {
          status: 'Pending',
          note: sanitize(body.notes, 300) || 'Repair order created',
          at: now,
        },
      ],
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('repairOrders').insertOne(doc);
    doc._id = ins.insertedId;

    await db.collection('vehicleJobCards').insertOne({
      repairOrderId: ins.insertedId.toHexString(),
      garageId: gid.toHexString(),
      vehicleId: doc.vehicleId,
      vehicleInfo: doc.vehicleInfo,
      intakeChecklist: [],
      diagnosticNotes: sanitize(body.notes, 500),
      odometerIn: null,
      fuelLevel: null,
      createdAt: now,
      updatedAt: now,
    });

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'workshop.order_create',
      targetId: ins.insertedId.toHexString(),
      targetType: 'repairOrder',
    });

    return jsonResponse({ item: doc }, 201);
  });
