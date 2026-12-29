// src/pages/api/b2b/orders/index.ts — GET list & POST create B2B wholesale purchase orders
import type { APIRoute } from 'astro';
import type { ObjectId } from 'mongodb';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../../lib/api-response';
import {
  assertGarageAccess,
  getAccessibleGarageIds,
  requireRoles,
  writeAuditLog,
} from '../../../../lib/auth';
import { recomputeGarageCredit } from '../../../../lib/domain/b2b-credit';
import { formatUtcYyyyMmDd, randomHex } from '../../../../lib/domain/workshop-helpers';
import { getDb } from '../../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../../lib/serializers';
import { clampNumber, sanitize } from '../../../../lib/validation';

export const GET: APIRoute = async ({ request, url }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['garage', 'mechanic', 'admin']);

    const garageId = url.searchParams.get('garageId');
    const status = url.searchParams.get('status');
    const paymentStatus = url.searchParams.get('paymentStatus');

    const filt: Record<string, any> = {};
    if (user.role === 'admin') {
      if (garageId) {
        filt.garageId = sanitize(garageId, 60);
      }
    } else {
      const gids = await getAccessibleGarageIds(db, user);
      if (garageId) {
        if (!gids.includes(garageId)) {
          throw new AppError(403, 'Forbidden for this garage');
        }
        filt.garageId = garageId;
      } else {
        filt.garageId = { $in: gids };
      }
    }

    if (status) {
      filt.status = sanitize(status, 30);
    }
    if (paymentStatus) {
      filt.paymentStatus = sanitize(paymentStatus, 30);
    }

    const items = await db
      .collection('partsPurchaseOrders')
      .find(filt)
      .sort({ createdAt: -1 })
      .limit(100)
      .toArray();

    return jsonResponse({ items });
  });

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['garage', 'mechanic', 'admin']);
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

    const rawItems = body.items;
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      throw new AppError(400, 'At least one item is required');
    }

    const paymentMode = sanitize(body.paymentMode, 30) || 'trade_credit';
    if (!['trade_credit', 'paystation', 'cod'].includes(paymentMode)) {
      throw new AppError(400, 'Invalid paymentMode');
    }

    const garage = await db.collection('garages').findOne({ _id: gid });
    if (!garage) {
      throw new AppError(404, 'Garage not found');
    }

    const lineItems: Array<Record<string, any>> = [];
    let totalAmount = 0;
    const decremented: Array<[ObjectId, number]> = [];
    let now = utcNow();
    let creditDueDate: Date | null = null;

    try {
      for (const raw of rawItems) {
        const qty = Math.trunc(clampNumber(raw?.qty ?? raw?.quantity, 1, 500, 1));
        const sku = sanitize(raw?.sku, 60).toUpperCase();
        const partOid = toObjectId(raw?.partId);
        const query: Record<string, any> = { stockQty: { $gte: qty }, active: { $ne: false } };
        if (sku) {
          query.sku = sku;
        } else if (partOid) {
          query._id = partOid;
        } else {
          throw new AppError(400, 'Each item must include sku or partId');
        }

        const part = await db
          .collection('wholesaleParts')
          .findOneAndUpdate(query, { $inc: { stockQty: -qty } });

        if (!part) {
          throw new AppError(409, `Insufficient stock or inactive part: ${sku || raw?.partId}`);
        }
        decremented.push([part._id, qty]);
        const unitPrice = Math.round(Number(part.wholesalePriceBdt || 0));
        const lineTotal = unitPrice * qty;
        totalAmount += lineTotal;
        lineItems.push({
          partId: part._id.toHexString(),
          sku: part.sku,
          name: part.name,
          qty,
          unitPriceBdt: unitPrice,
          lineTotalBdt: lineTotal,
        });
      }

      now = utcNow();
      if (paymentMode === 'trade_credit') {
        const creditInfo = await recomputeGarageCredit(db, gid.toHexString());
        const acct = creditInfo.account;
        if (acct.status !== 'active') {
          throw new AppError(403, `Trade credit is not active (status: ${acct.status})`);
        }
        if (acct.availableCreditBdt < totalAmount) {
          throw new AppError(
            400,
            `Insufficient available trade credit (available: BDT ${acct.availableCreditBdt})`
          );
        }

        const updatedAcct = await db.collection('garageCreditAccounts').findOneAndUpdate(
          {
            garageId: gid.toHexString(),
            status: 'active',
            availableCreditBdt: { $gte: totalAmount },
          },
          {
            $inc: { usedCreditBdt: totalAmount, availableCreditBdt: -totalAmount },
            $set: { updatedAt: now },
          }
        );
        if (!updatedAcct) {
          throw new AppError(409, 'Concurrent trade credit drawdown exceeded available limit');
        }
        const termDays = Math.trunc(Number(acct.termDays || 14));
        creditDueDate = new Date(now.getTime() + termDays * 86_400_000);
      }
    } catch (err) {
      for (const [pOid, qty] of decremented) {
        await db.collection('wholesaleParts').updateOne({ _id: pOid }, { $inc: { stockQty: qty } });
      }
      throw err;
    }

    const poNumber = `PO-${formatUtcYyyyMmDd(now)}-${randomHex(2)}`;
    const poDoc: Record<string, any> = {
      poNumber,
      garageId: gid.toHexString(),
      garageName: garage.name || '',
      orderedBy: user.id,
      repairOrderId: sanitize(body.repairOrderId, 60) || null,
      items: lineItems,
      totalAmount,
      paymentMode,
      paymentStatus: 'unpaid',
      creditDueDate,
      status: 'pending',
      notes: sanitize(body.notes, 500),
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('partsPurchaseOrders').insertOne(poDoc);
    poDoc._id = ins.insertedId;

    if (paymentMode === 'trade_credit') {
      await db.collection('creditLedgerEntries').insertOne({
        garageId: gid.toHexString(),
        poId: ins.insertedId.toHexString(),
        poNumber,
        type: 'drawdown',
        amountBdt: totalAmount,
        note: `Trade credit drawdown for ${poNumber}`,
        createdAt: now,
      });
    }

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'b2b.order_create',
      targetId: ins.insertedId.toHexString(),
      targetType: 'partsPurchaseOrder',
      details: { poNumber, totalAmount, paymentMode },
    });

    return jsonResponse({ item: poDoc }, 201);
  });
