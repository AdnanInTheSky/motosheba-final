import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireRoles, writeAuditLog } from '../../../lib/auth';
import { sendSms } from '../../../lib/integrations/bulksmsbd';
import { getDb } from '../../../lib/mongodb';
import { toObjectId, utcNow } from '../../../lib/serializers';
import { sanitize } from '../../../lib/validation';

export const POST: APIRoute = async ({ request, url }) =>
  handleApi(async () => {
    const db = await getDb();
    const adminUser = await requireRoles(request, db, ['admin']);
    const action = url.searchParams.get('action') || 'manual';
    const body = await readJsonBody(request);
    const now = utcNow();

    if (action === 'brta-alerts') {
      const cutoff7d = new Date(now.getTime() - 7 * 86_400_000);
      const vehicles = await db
        .collection('vehicles')
        .find({
          $or: [
            { lastExpiryAlertSentAt: null },
            { lastExpiryAlertSentAt: { $exists: false } },
            { lastExpiryAlertSentAt: { $lt: cutoff7d } },
          ],
        })
        .limit(300)
        .toArray();

      let matched = 0;
      let sent = 0;
      const results: Array<Record<string, any>> = [];

      for (const v of vehicles) {
        const expiries = v.brtaExpiries || {};
        const alerts: string[] = [];
        for (const [label, key] of [
          ['Tax Token', 'taxTokenExpiry'],
          ['Fitness', 'fitnessExpiry'],
          ['Insurance', 'insuranceExpiry'],
        ] as const) {
          const rawD = expiries[key];
          if (!rawD) continue;
          const datePart = String(rawD).slice(0, 10);
          const dt = new Date(`${datePart}T00:00:00Z`);
          if (Number.isNaN(dt.getTime())) continue;
          const days = Math.floor((dt.getTime() - now.getTime()) / 86_400_000);
          if (days >= -5 && days <= 15) {
            alerts.push(`${label} (${datePart})`);
          }
        }
        if (alerts.length === 0) continue;
        matched += 1;

        const ownerOid = toObjectId(v.ownerId);
        const owner = ownerOid ? await db.collection('users').findOne({ _id: ownerOid }) : null;
        const phone = owner?.phone;
        const msg = `MotoSheba BRTA Alert: ${v.registrationNumber} has expiring documents: ${alerts.join(', ')}.`;
        const smsRes = await sendSms(phone, msg);
        if (smsRes.ok) {
          sent += 1;
          await db.collection('vehicles').updateOne({ _id: v._id }, { $set: { lastExpiryAlertSentAt: now } });
        }
        results.push({
          registrationNumber: v.registrationNumber,
          ok: smsRes.ok,
          simulated: smsRes.simulated,
        });
      }

      await writeAuditLog(db, {
        actorId: adminUser.id,
        actorRole: adminUser.role,
        action: 'admin.brta_sms_alerts',
        targetType: 'vehicle',
        details: { scanned: vehicles.length, matched, sent },
      });
      return jsonResponse({ ok: true, scanned: vehicles.length, matched, sent, results });
    }

    const number = sanitize(body.number, 30);
    const message = sanitize(body.message, 480);
    if (!number || !message) throw new AppError(400, 'number and message are required');

    const smsRes = await sendSms(number, message);
    await writeAuditLog(db, {
      actorId: adminUser.id,
      actorRole: adminUser.role,
      action: 'admin.sms_manual',
      targetType: 'sms',
      details: { number, ok: smsRes.ok, simulated: smsRes.simulated },
    });

    if (!smsRes.ok) {
      throw new AppError(502, smsRes.message || 'SMS failed', { code: smsRes.code });
    }
    return jsonResponse({
      ok: true,
      number: smsRes.number || number,
      simulated: Boolean(smsRes.simulated),
      message: smsRes.message || 'SMS sent',
    });
  });
