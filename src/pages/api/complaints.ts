import crypto from 'node:crypto';
import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../lib/api-response';
import {
  getAccessibleGarageIds,
  requireAuth,
  requireRoles,
  writeAuditLog,
} from '../../lib/auth';
import { recomputeGarageCredit } from '../../lib/domain/b2b-credit';
import { getDb } from '../../lib/mongodb';
import { toObjectId, utcNow } from '../../lib/serializers';
import { sanitize } from '../../lib/validation';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireAuth(request, db);
    const url = new URL(request.url);
    const status = url.searchParams.get('status');

    const filt: Record<string, any> = {};
    if (user.role === 'admin') {
      // admin sees all
    } else if (['garage', 'mechanic'].includes(user.role)) {
      const gids = await getAccessibleGarageIds(db, user);
      filt.garageId = { $in: gids };
    } else {
      filt.raisedBy = user.id;
    }

    if (status) {
      filt.status = sanitize(status, 30);
    }

    const items = await db
      .collection('complaints')
      .find(filt)
      .sort({ createdAt: -1 })
      .limit(100)
      .toArray();

    return jsonResponse({ items });
  });

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['buyer', 'seller', 'dealer', 'admin']);
    const body = await readJsonBody(request);

    const invId = toObjectId(body.invoiceId);
    const summary = sanitize(body.issueSummary || body.description, 1000);
    if (!invId || !summary) {
      throw new AppError(400, 'Valid invoiceId and issueSummary are required');
    }

    const invoice = await db.collection('invoices').findOne({ _id: invId });
    if (!invoice) {
      throw new AppError(404, 'Invoice not found');
    }
    if (invoice.customerId !== user.id && user.role !== 'admin') {
      throw new AppError(403, 'You can only file warranty claims for your own invoices');
    }
    if (invoice.paymentStatus !== 'paid') {
      throw new AppError(400, '30-Day Service Warranty applies to paid invoices only');
    }

    const now = utcNow();
    const created = invoice.paidAt || invoice.createdAt;
    if (created) {
      const createdDate = new Date(created);
      const diffDays = Math.floor((now.getTime() - createdDate.getTime()) / 86_400_000);
      if (diffDays > 30) {
        throw new AppError(400, '30-day warranty window has expired for this invoice');
      }
    }

    const doc: Record<string, any> = {
      complaintRef: `WRN-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      invoiceId: invId.toHexString(),
      invoiceNumber: invoice.invoiceNumber,
      garageId: invoice.garageId,
      garageName: invoice.garageName || '',
      raisedBy: user.id,
      raisedByName: user.name || '',
      issueSummary: summary,
      status: 'open',
      resolutionNote: null,
      createdAt: now,
      updatedAt: now,
    };

    const ins = await db.collection('complaints').insertOne(doc);
    doc._id = ins.insertedId;

    if (invoice.garageId) {
      await recomputeGarageCredit(db, String(invoice.garageId));
    }

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'complaint.create',
      targetId: ins.insertedId.toHexString(),
      targetType: 'complaint',
    });

    return jsonResponse({ item: doc }, 201);
  });

export const PATCH: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['admin']);
    const body = await readJsonBody(request);

    const cid = toObjectId(body.id);
    const newStatus = sanitize(body.status, 30);
    if (!cid || !['open', 'resolved', 'rejected'].includes(newStatus)) {
      throw new AppError(
        400,
        'Valid complaint id and status (open|resolved|rejected) are required'
      );
    }

    const comp = await db.collection('complaints').findOne({ _id: cid });
    if (!comp) {
      throw new AppError(404, 'Complaint not found');
    }

    const now = utcNow();
    await db.collection('complaints').updateOne(
      { _id: cid },
      {
        $set: {
          status: newStatus,
          resolutionNote: sanitize(body.resolutionNote, 500),
          resolvedBy: user.id,
          updatedAt: now,
        },
      }
    );

    if (comp.garageId) {
      await recomputeGarageCredit(db, String(comp.garageId));
    }

    const updated = await db.collection('complaints').findOne({ _id: cid });
    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'complaint.update',
      targetId: cid.toHexString(),
      targetType: 'complaint',
      details: { status: newStatus },
    });

    return jsonResponse({ item: updated });
  });
