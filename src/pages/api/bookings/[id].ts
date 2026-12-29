import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { assertGarageAccess, requireRoles, writeAuditLog } from '../../../lib/auth';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { clampNumber, sanitize } from '../../../lib/validation';

const VALID_BOOKING_STATUSES = [
  'scheduled',
  'quoted',
  'approved',
  'in_progress',
  'completed',
  'cancelled',
] as const;

export const PATCH: APIRoute = async ({ params, request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['buyer', 'seller', 'garage', 'admin']);
    const body = await readJsonBody(request);

    const bid = toObjectId(params.id);
    if (!bid) {
      throw new AppError(400, 'Invalid booking ID');
    }
    const booking = await db.collection('bookings').findOne({ _id: bid });
    if (!booking) {
      throw new AppError(404, 'Booking not found');
    }

    if (user.role === 'garage') {
      const hasAccess = await assertGarageAccess(db, user, booking.garageId);
      if (!hasAccess) throw new AppError(403, 'Forbidden');
    } else if (user.role !== 'admin' && booking.buyerId !== user.id) {
      throw new AppError(403, 'Forbidden');
    }

    const newStatus = sanitize(body.status, 30);
    if (!VALID_BOOKING_STATUSES.includes(newStatus as any)) {
      throw new AppError(400, 'Invalid booking status');
    }

    // Driver-Proof Gate: require approved quotation before in_progress if a quotation exists
    const quotation = booking.quotation;
    if (newStatus === 'in_progress' && quotation && !quotation.approved) {
      throw new AppError(
        400,
        'Owner must approve the quotation (or verify 4-digit code) before work can begin'
      );
    }

    const now = utcNow();
    await db
      .collection('bookings')
      .updateOne({ _id: bid }, { $set: { status: newStatus, updatedAt: now } });

    let serviceRecord: Record<string, any> | null = null;
    if (newStatus === 'completed' && booking.vehicleId) {
      const sr: Record<string, any> = {
        bookingId: bid.toHexString(),
        vehicleId: String(booking.vehicleId),
        garageId: booking.garageId,
        garageName: booking.garageName || '',
        workCompleted:
          sanitize(body.workCompleted, 500) || booking.serviceName || 'Service completed',
        partsUsed: sanitize(body.partsUsed, 300),
        invoiceTotal: Math.round(
          clampNumber(body.invoiceTotal ?? booking.price ?? 0, 0, 5_000_000, 0)
        ),
        serviceDate: now.toISOString().slice(0, 10),
        provenanceStatus: 'verified',
        submittedBy: user.id,
        createdAt: now,
      };
      const srIns = await db.collection('serviceRecords').insertOne(sr);
      sr._id = srIns.insertedId;
      serviceRecord = sr;
    }

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'booking.update_status',
      targetId: bid.toHexString(),
      targetType: 'booking',
      details: { status: newStatus },
    });

    return jsonResponse({ ok: true, status: newStatus, serviceRecord });
  });
