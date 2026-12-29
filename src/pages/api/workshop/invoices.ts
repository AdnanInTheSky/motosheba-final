// src/pages/api/workshop/invoices.ts — GET list & POST generate workshop invoices
import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import {
  assertGarageAccess,
  getAccessibleGarageIds,
  requireAuth,
  requireRoles,
  writeAuditLog,
} from '../../../lib/auth';
import {
  formatUtcDateDash,
  formatUtcYyyyMmDd,
  randomHex,
} from '../../../lib/domain/workshop-helpers';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { clampNumber, sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ request, url }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);

    const filt: Record<string, any> = {};
    if (user.role === 'admin') {
      // no filter
    } else if (user.role === 'garage' || user.role === 'mechanic') {
      const gids = await getAccessibleGarageIds(db, user);
      filt.garageId = { $in: gids };
    } else {
      filt.customerId = user.id;
    }

    const pageNum = Math.trunc(clampNumber(url.searchParams.get('page'), 1, 500, 1));
    const limitNum = Math.trunc(clampNumber(url.searchParams.get('limit'), 1, 100, 20));
    const total = await db.collection('invoices').countDocuments(filt);
    const items = await db
      .collection('invoices')
      .find(filt)
      .sort({ createdAt: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum)
      .toArray();

    return jsonResponse({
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

    const roId = toObjectId(body.repairOrderId);
    if (!roId) {
      throw new AppError(400, 'Valid repairOrderId is required');
    }
    const order = await db.collection('repairOrders').findOne({ _id: roId });
    if (!order) {
      throw new AppError(404, 'Repair order not found');
    }
    if (!(await assertGarageAccess(db, user, order.garageId))) {
      throw new AppError(403, 'Forbidden');
    }

    const roStr = roId.toHexString();
    const existing = await db.collection('invoices').findOne({ repairOrderId: roStr });
    if (existing) {
      return jsonResponse({ item: existing, alreadyGenerated: true }, 201);
    }

    const [laborRecords, partsUsage] = await Promise.all([
      db.collection('laborRecords').find({ repairOrderId: roStr }).limit(100).toArray(),
      db.collection('partsUsage').find({ repairOrderId: roStr }).limit(100).toArray(),
    ]);

    const laborTotal = laborRecords.reduce((sum, r) => sum + Math.round(Number(r.totalCost || 0)), 0);
    const partsTotal = partsUsage.reduce((sum, p) => sum + Math.round(Number(p.totalCost || 0)), 0);
    const baseFeeFallback =
      laborTotal === 0 && partsTotal === 0 ? Number(order.estimatedTotal ?? 0) : 0;
    const baseFee = Math.round(clampNumber(body.baseServiceFee, 0, 5_000_000, baseFeeFallback));
    const subtotal = laborTotal + partsTotal + baseFee;
    const vatPct = clampNumber(body.vatPct ?? 5, 0, 25, 5);
    const vatAmount = Math.round((subtotal * vatPct) / 100.0);
    const grandTotal = subtotal + vatAmount;

    const now = utcNow();
    const invNo = `INV-${formatUtcYyyyMmDd(now)}-${randomHex(2)}`;
    const invDoc: Record<string, any> = {
      invoiceNumber: invNo,
      repairOrderId: roStr,
      orderNumber: order.orderNumber,
      garageId: order.garageId,
      garageName: order.garageName || '',
      customerId: order.customerId,
      customerName: order.customerName || '',
      vehicleId: order.vehicleId,
      vehicleInfo: order.vehicleInfo || '',
      serviceSummary: sanitize(body.serviceSummary, 500) || order.serviceName || 'Workshop Service',
      baseServiceFee: baseFee,
      laborTotal,
      partsTotal,
      subtotal,
      vatPct,
      vatAmount,
      grandTotal,
      totalAmount: grandTotal,
      paymentStatus: 'unpaid',
      paidAt: null,
      createdBy: user.id,
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('invoices').insertOne(invDoc);
    invDoc._id = ins.insertedId;

    await db.collection('repairOrders').updateOne(
      { _id: roId },
      { $set: { invoiceId: ins.insertedId.toHexString(), invoiceNumber: invNo, updatedAt: now } }
    );

    // Append verified service record to Vehicle Digital Passport if linked to a registered vehicle
    if (order.vehicleId) {
      const partsSummary = partsUsage
        .map((p) => `${p.partName} x${p.qty ?? 1}`)
        .join(', ');
      await db.collection('serviceRecords').insertOne({
        bookingId: order.appointmentId,
        repairOrderId: roStr,
        invoiceNumber: invNo,
        vehicleId: String(order.vehicleId),
        garageId: order.garageId,
        garageName: order.garageName || '',
        workCompleted: invDoc.serviceSummary,
        partsUsed: partsSummary,
        invoiceTotal: grandTotal,
        serviceDate: formatUtcDateDash(now),
        provenanceStatus: 'verified',
        submittedBy: user.id,
        createdAt: now,
      });
    }

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'workshop.invoice_create',
      targetId: ins.insertedId.toHexString(),
      targetType: 'invoice',
      details: { invoiceNumber: invNo, grandTotal },
    });

    return jsonResponse({ item: invDoc }, 201);
  });
