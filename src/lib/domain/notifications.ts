// src/lib/domain/notifications.ts — Multi-channel (in-app, SMS, email) notification dispatch, dedupe & retry
import type { Db } from 'mongodb';
import { toObjectId, utcNow } from '../serializers';
import { sendSms } from '../integrations/bulksmsbd';
import { sendEmail } from '../integrations/resend';

export const DEFAULT_TEMPLATES: Record<
  string,
  { category: string; subject: string; sms: string; email: string }
> = {
  'appointment.confirmed': {
    category: 'appointments',
    subject: 'Appointment Confirmed — {{garageName}} ({{date}} {{startTime}})',
    sms: 'MotoSheba: Your booking {{referenceCode}} at {{garageName}} is confirmed for {{date}} at {{startTime}} ({{serviceName}}).',
    email:
      'Hello {{customerName}},\n\nYour service appointment {{referenceCode}} at {{garageName}} is confirmed.\nDate: {{date}}\nTime: {{startTime}} - {{endTime}}\nService: {{serviceName}}\nVehicle: {{vehicleInfo}}\n\nThank you for choosing MotoSheba.',
  },
  'appointment.modified': {
    category: 'appointments',
    subject: 'Appointment Updated — {{referenceCode}}',
    sms: 'MotoSheba: Booking {{referenceCode}} at {{garageName}} was updated to {{date}} {{startTime}}.',
    email:
      'Hello {{customerName}},\n\nYour appointment {{referenceCode}} at {{garageName}} has been updated to {{date}} {{startTime}} - {{endTime}}.\nReason/Note: {{note}}',
  },
  'appointment.cancelled': {
    category: 'appointments',
    subject: 'Appointment Cancelled — {{referenceCode}}',
    sms: 'MotoSheba: Booking {{referenceCode}} at {{garageName}} on {{date}} has been cancelled.',
    email:
      'Hello {{customerName}},\n\nYour appointment {{referenceCode}} at {{garageName}} on {{date}} has been cancelled.\nReason: {{note}}',
  },
  'appointment.incoming_garage': {
    category: 'garage_ops',
    subject: 'New Workshop Booking — {{referenceCode}}',
    sms: 'MotoSheba Workshop: New booking {{referenceCode}} from {{customerName}} on {{date}} {{startTime}} ({{serviceName}}).',
    email:
      'New booking {{referenceCode}} received for {{garageName}}.\nCustomer: {{customerName}} ({{customerPhone}})\nDate: {{date}} {{startTime}}\nService: {{serviceName}}\nVehicle: {{vehicleInfo}}',
  },
  'repair_order.status_changed': {
    category: 'repairs',
    subject: 'Repair Update ({{status}}) — {{orderNumber}}',
    sms: "MotoSheba: Repair order {{orderNumber}} for {{vehicleInfo}} is now '{{status}}'. {{note}}",
    email:
      'Hello {{customerName}},\n\nYour vehicle repair order {{orderNumber}} ({{vehicleInfo}}) at {{garageName}} has moved to stage: {{status}}.\nUpdate note: {{note}}',
  },
  'garage_financing.status_changed': {
    category: 'financing',
    subject: 'Garage Financing Update — {{referenceCode}} ({{status}})',
    sms: 'MotoSheba Finance: Garage financing {{referenceCode}} status is now {{status}}.',
    email:
      'Hello {{applicantName}},\n\nYour garage financing application {{referenceCode}} status has been updated to: {{status}}.\nRemarks: {{note}}',
  },
  'vehicle_loan.status_changed': {
    category: 'financing',
    subject: 'Vehicle Loan Application Update — {{referenceCode}} ({{status}})',
    sms: 'MotoSheba Loans: Application {{referenceCode}} status is now {{status}}.',
    email:
      'Hello {{applicantName}},\n\nYour vehicle-backed loan application {{referenceCode}} is now: {{status}}.\nRemarks: {{note}}',
  },
  'insurance.renewal_reminder': {
    category: 'insurance',
    subject: 'Insurance Renewal Reminder — {{policyNumber}}',
    sms: 'MotoSheba Insurance: Policy {{policyNumber}} ({{vehicleLabel}}) expires on {{renewalDate}} ({{daysLeft}} days left).',
    email:
      'Hello {{customerName}},\n\nYour motor insurance policy {{policyNumber}} for {{vehicleLabel}} is due for renewal on {{renewalDate}} ({{daysLeft}} days remaining).',
  },
  'insurance.claim_status_changed': {
    category: 'insurance',
    subject: 'Insurance Claim Update — {{claimNumber}} ({{status}})',
    sms: "MotoSheba Claims: Claim {{claimNumber}} is now '{{status}}'. {{note}}",
    email:
      'Hello {{customerName}},\n\nYour insurance claim {{claimNumber}} status has been updated to: {{status}}.\nRemarks: {{note}}',
  },
  'payment.verified': {
    category: 'payments',
    subject: 'Payment Receipt — {{invoiceNumber}} (BDT {{amount}})',
    sms: 'MotoSheba Pay: Payment of BDT {{amount}} for {{title}} (Inv {{invoiceNumber}}) verified. TrxID: {{trxId}}.',
    email:
      'Hello {{customerName}},\n\nYour payment of BDT {{amount}} for {{title}} has been verified.\nInvoice: {{invoiceNumber}}\nTransaction ID: {{trxId}}\nMethod: {{paymentMethod}}\n\nThank you.',
  },
  'b2b_credit.due_soon_3d': {
    category: 'financing',
    subject: 'Trade Credit Due in 3 Days — {{poNumber}}',
    sms: 'MotoSheba B2B: Credit PO {{poNumber}} (BDT {{amount}}) is due on {{dueDate}} (3 days left).',
    email:
      'Hello {{garageName}},\n\nYour B2B wholesale parts PO {{poNumber}} (BDT {{amount}}) is due on {{dueDate}}. Please settle on time to keep your credit line active.',
  },
  'b2b_credit.due_today': {
    category: 'financing',
    subject: 'Trade Credit Due Today — {{poNumber}}',
    sms: 'MotoSheba B2B: Credit PO {{poNumber}} (BDT {{amount}}) is due TODAY ({{dueDate}}).',
    email:
      'Hello {{garageName}},\n\nReminder: Your B2B wholesale parts PO {{poNumber}} (BDT {{amount}}) is due today ({{dueDate}}).',
  },
  'b2b_credit.overdue': {
    category: 'financing',
    subject: 'Trade Credit Overdue — {{poNumber}} (Credit Line Frozen)',
    sms: 'MotoSheba B2B: PO {{poNumber}} (BDT {{amount}}) is OVERDUE. Your trade credit line is temporarily frozen until settled.',
    email:
      'Hello {{garageName}},\n\nYour B2B wholesale parts PO {{poNumber}} (BDT {{amount}}) passed its due date ({{dueDate}}). Your trade credit line has been temporarily frozen until payment is completed.',
  },
};

export function renderTemplate(text: string, data?: Record<string, any> | null): string {
  const payload = data || {};
  return String(text || '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key) => {
    const val = payload[key];
    return val === null || val === undefined ? '' : String(val);
  });
}

export async function getTemplate(db: Db, eventKey: string): Promise<Record<string, any>> {
  const custom = await db
    .collection('notificationTemplates')
    .findOne({ eventKey, active: { $ne: false } });
  if (custom) return custom;
  const base = DEFAULT_TEMPLATES[eventKey];
  if (base) return { eventKey, ...base, active: true };
  return {
    eventKey,
    category: 'general',
    subject: 'MotoSheba Notification',
    sms: '{{message}}',
    email: '{{message}}',
    active: true,
  };
}

export async function getUserPreferences(db: Db, userId?: string | null): Promise<Record<string, any>> {
  const defaults = {
    smsEnabled: true,
    emailEnabled: true,
    inAppEnabled: true,
    categories: {
      appointments: true,
      repairs: true,
      financing: true,
      insurance: true,
      payments: true,
      garage_ops: true,
    },
  };
  if (!userId) return defaults;
  const doc = await db.collection('notificationPreferences').findOne({ userId: String(userId) });
  if (!doc) return { userId: String(userId), ...defaults };
  return {
    ...defaults,
    ...doc,
    categories: { ...defaults.categories, ...(doc.categories || {}) },
  };
}

export async function dispatchNotification(
  db: Db,
  params: {
    eventKey: string;
    eventId?: string | null;
    userId?: string | null;
    phone?: string | null;
    email?: string | null;
    data?: Record<string, any> | null;
    channels?: string[] | null;
  }
): Promise<Array<Record<string, any>>> {
  const template = await getTemplate(db, params.eventKey);
  const category = template.category || 'general';
  const targetChannels = params.channels || ['in_app', 'sms', 'email'];

  let resolvedPhone = params.phone || '';
  let resolvedEmail = params.email || '';
  const payload: Record<string, any> = { ...(params.data || {}) };

  if (params.userId && (!resolvedPhone || !resolvedEmail || !payload.customerName)) {
    const oid = toObjectId(params.userId);
    if (oid) {
      const u = await db.collection('users').findOne({ _id: oid }, { projection: { passwordHash: 0 } });
      if (u) {
        resolvedPhone = resolvedPhone || u.phone || '';
        resolvedEmail = resolvedEmail || u.email || '';
        if (!payload.customerName) payload.customerName = u.name || 'Customer';
      }
    }
  }

  const prefs = await getUserPreferences(db, params.userId);
  const catEnabled = prefs.categories?.[category] !== false;

  const subject = renderTemplate(template.subject || 'MotoSheba Notification', payload);
  const smsBody = renderTemplate(template.sms || '', payload);
  const emailBody = renderTemplate(template.email || '', payload);

  const results: Array<Record<string, any>> = [];
  const recipientKey = String(params.userId || resolvedEmail || resolvedPhone || 'anon');

  for (const ch of targetChannels) {
    const dedupeKey = params.eventId ? `${params.eventKey}:${params.eventId}:${recipientKey}:${ch}` : null;
    if (dedupeKey) {
      const existing = await db.collection('notifications').findOne({ dedupeKey });
      if (existing) {
        results.push({ channel: ch, status: 'deduped', id: existing._id.toHexString() });
        continue;
      }
    }

    const channelAllowed =
      catEnabled &&
      ((ch === 'in_app' && prefs.inAppEnabled !== false) ||
        (ch === 'sms' && prefs.smsEnabled !== false) ||
        (ch === 'email' && prefs.emailEnabled !== false));

    const now = utcNow();
    const doc: Record<string, any> = {
      userId: params.userId ? String(params.userId) : null,
      eventKey: params.eventKey,
      eventId: params.eventId ? String(params.eventId) : null,
      category,
      channel: ch,
      recipient: ch === 'sms' ? resolvedPhone : ch === 'email' ? resolvedEmail : String(params.userId || ''),
      subject,
      message: ch === 'sms' ? smsBody : emailBody,
      status: 'pending',
      read: false,
      attempts: 1,
      error: null,
      provider: null,
      providerMessageId: null,
      providerResponse: null,
      createdAt: now,
      updatedAt: now,
    };
    if (dedupeKey) doc.dedupeKey = dedupeKey;

    if (!channelAllowed) {
      doc.status = 'skipped_preference';
    } else if (ch === 'in_app') {
      doc.status = 'delivered';
      doc.provider = 'in_app';
    } else if (ch === 'sms') {
      if (!resolvedPhone) {
        doc.status = 'failed';
        doc.error = 'No recipient phone number';
      } else {
        const res = await sendSms(resolvedPhone, smsBody);
        doc.provider = 'bulkbdsms';
        doc.providerResponse = res;
        if (res.ok) doc.status = res.simulated ? 'simulated' : 'sent';
        else {
          doc.status = 'failed';
          doc.error = res.message || 'SMS send failed';
        }
      }
    } else if (ch === 'email') {
      if (!resolvedEmail) {
        doc.status = 'failed';
        doc.error = 'No recipient email address';
      } else {
        const res = await sendEmail({ to: resolvedEmail, subject, text: emailBody });
        doc.provider = res.provider || 'resend';
        doc.providerMessageId = res.providerMessageId || null;
        doc.providerResponse = res;
        if (res.ok) doc.status = res.simulated ? 'simulated' : 'sent';
        else {
          doc.status = 'failed';
          doc.error = res.error || 'Email send failed';
        }
      }
    }

    try {
      const ins = await db.collection('notifications').insertOne(doc);
      results.push({ channel: ch, status: doc.status, id: ins.insertedId.toHexString() });
    } catch (err: any) {
      if (err?.code === 11000) {
        results.push({ channel: ch, status: 'deduped' });
      } else {
        throw err;
      }
    }
  }

  return results;
}

export async function retryNotification(db: Db, notificationId: string) {
  const oid = toObjectId(notificationId);
  if (!oid) return null;
  const doc = await db.collection('notifications').findOne({ _id: oid });
  if (!doc) return null;

  const ch = doc.channel;
  let status = doc.status;
  let err: string | null = null;
  let provResp: any = null;
  let provMsgId = doc.providerMessageId ?? null;

  if (ch === 'sms') {
    const res = await sendSms(doc.recipient, doc.message || '');
    provResp = res;
    if (res.ok) status = res.simulated ? 'simulated' : 'sent';
    else {
      status = 'failed';
      err = res.message;
    }
  } else if (ch === 'email') {
    const res = await sendEmail({
      to: doc.recipient || '',
      subject: doc.subject || 'MotoSheba Notification',
      text: doc.message || '',
    });
    provResp = res;
    provMsgId = res.providerMessageId || provMsgId;
    if (res.ok) status = res.simulated ? 'simulated' : 'sent';
    else {
      status = 'failed';
      err = res.error;
    }
  }

  const now = utcNow();
  await db.collection('notifications').updateOne(
    { _id: oid },
    {
      $set: {
        status,
        error: err,
        providerMessageId: provMsgId,
        providerResponse: provResp,
        updatedAt: now,
      },
      $inc: { attempts: 1 },
    }
  );
  return db.collection('notifications').findOne({ _id: oid });
}
