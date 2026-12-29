import crypto from 'node:crypto';
import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../lib/api-response';
import {
  assertGarageAccess,
  hashPassword,
  requireRoles,
  verifyPassword,
  writeAuditLog,
} from '../../lib/auth';
import { sendSms } from '../../lib/integrations/bulksmsbd';
import { getDb } from '../../lib/mongodb';
import { toObjectId, utcNow } from '../../lib/serializers';
import { clampNumber, sanitize } from '../../lib/validation';

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['garage', 'admin']);
    const body = await readJsonBody(request);

    const bid = toObjectId(body.bookingId);
    const amount = Math.round(clampNumber(body.amount, 100, 5_000_000, 0));
    if (!bid || amount <= 0) {
      throw new AppError(400, 'Valid bookingId and amount are required');
    }

    const booking = await db.collection('bookings').findOne({ _id: bid });
    if (!booking) {
      throw new AppError(404, 'Booking not found');
    }
    if (!(await assertGarageAccess(db, user, booking.garageId))) {
      throw new AppError(403, 'Forbidden');
    }

    const code = String(crypto.randomInt(1000, 10000));
    const now = utcNow();
    const quotation = {
      amount,
      notes: sanitize(body.notes, 500),
      approvalCodeHash: hashPassword(code),
      approved: false,
      approvedAt: null,
      issuedBy: user.id,
      issuedAt: now,
    };

    await db
      .collection('bookings')
      .updateOne(
        { _id: bid },
        { $set: { quotation, status: 'quoted', updatedAt: now } }
      );

    let phone = booking.buyerPhone;
    if (!phone && booking.buyerId) {
      const bOid = toObjectId(booking.buyerId);
      if (bOid) {
        const u = await db.collection('users').findOne({ _id: bOid });
        if (u) phone = u.phone;
      }
    }

    const smsRes = await sendSms(
      phone,
      `MotoSheba Quotation: ${booking.garageName} quoted BDT ${amount}. Approval code: ${code}`
    );

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'quotation.issue',
      targetId: bid.toHexString(),
      targetType: 'booking',
      details: { amount },
    });

    const resp: Record<string, any> = { ok: true, status: 'quoted', smsStatus: smsRes };
    if (smsRes.simulated) {
      resp.demoApprovalCode = code;
    }
    return jsonResponse(resp);
  });

export const PATCH: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['buyer', 'seller', 'garage', 'admin']);
    const body = await readJsonBody(request);

    const bid = toObjectId(body.bookingId);
    const action = sanitize(body.action, 30);
    if (!bid) {
      throw new AppError(400, 'Valid bookingId is required');
    }
    const booking = await db.collection('bookings').findOne({ _id: bid });
    if (!booking || !booking.quotation) {
      throw new AppError(404, 'Quotation not found');
    }

    if (booking.quotation.approved) {
      return jsonResponse({ ok: true, alreadyApproved: true, status: booking.status });
    }

    if (action === 'approve') {
      if (booking.buyerId !== user.id && user.role !== 'admin') {
        throw new AppError(403, 'Only the vehicle owner or admin can approve directly');
      }
    } else if (action === 'verify_code') {
      if (
        !['garage', 'admin'].includes(user.role) ||
        !(await assertGarageAccess(db, user, booking.garageId))
      ) {
        throw new AppError(403, 'Forbidden');
      }
      const code = sanitize(body.code, 10);
      if (!verifyPassword(code, booking.quotation.approvalCodeHash || '')) {
        throw new AppError(400, 'Invalid 4-digit approval code');
      }
    } else {
      throw new AppError(400, "Invalid action (expected 'approve' or 'verify_code')");
    }

    const now = utcNow();
    await db.collection('bookings').updateOne(
      { _id: bid },
      {
        $set: {
          'quotation.approved': true,
          'quotation.approvedAt': now,
          'quotation.approvedBy': user.id,
          status: 'approved',
          updatedAt: now,
        },
      }
    );

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: `quotation.${action}`,
      targetId: bid.toHexString(),
      targetType: 'booking',
    });

    return jsonResponse({ ok: true, approved: true, status: 'approved' });
  });
