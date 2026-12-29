// src/lib/integrations/resend.ts — Resend email delivery (REST API + Svix HMAC webhook verification)
import crypto from 'node:crypto';
import { config } from '../config';
import { isValidEmail } from '../validation';

const RESEND_API_URL = 'https://api.resend.com/emails';

export function getResendConfig() {
  const apiKey = config.RESEND_API_KEY.trim();
  const fromEmail = (config.RESEND_FROM_EMAIL || 'MotoSheba <no-reply@motosheba.com>').trim();
  const hasLive = Boolean(apiKey);
  return {
    provider: 'resend',
    fromEmail,
    hasLiveConfig: hasLive,
    mode: hasLive ? 'live_resend' : 'resend_local_simulation',
  };
}

function normalizeRecipients(recipients?: string | string[] | null): string[] {
  if (!recipients) return [];
  const items =
    typeof recipients === 'string'
      ? recipients.split(',').map((r) => r.trim())
      : recipients.map((r) => String(r).trim());
  return items.filter((r) => r && isValidEmail(r));
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildDefaultHtml(subject: string, text: string): string {
  const safeSubject = escapeHtml(subject);
  const paragraphs = (text || '')
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map(
      (line) =>
        `<p style='margin:0 0 12px;line-height:1.55;color:#1e293b'>${escapeHtml(line)}</p>`
    )
    .join('');
  return (
    "<!doctype html><html><body style='font-family:Arial,sans-serif;background:#f8fafc;padding:24px'>" +
    "<div style='max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden'>" +
    "<div style='background:#0f172a;color:#ffffff;padding:16px 24px'>" +
    "<strong style='font-size:18px'>MotoSheba</strong>" +
    `<div style='font-size:13px;color:#cbd5e1;margin-top:4px'>${safeSubject}</div>` +
    '</div>' +
    `<div style='padding:24px'>${paragraphs}</div>` +
    "<div style='padding:12px 24px;background:#f1f5f9;font-size:12px;color:#64748b'>" +
    'MotoSheba Automotive Ecosystem &bull; Bangladesh' +
    '</div></div></body></html>'
  );
}

export async function sendEmail(params: {
  to: string | string[];
  subject: string;
  text?: string;
  html?: string | null;
  cc?: string | string[] | null;
  bcc?: string | string[] | null;
  replyTo?: string | string[] | null;
  tags?: Array<{ name: string; value: string }>;
  maxRetries?: number;
}): Promise<Record<string, any>> {
  const cfg = getResendConfig();
  const toList = normalizeRecipients(params.to);
  if (toList.length === 0) {
    return {
      ok: false,
      simulated: false,
      provider: 'resend',
      status: 'failed',
      error: 'Valid recipient email is required',
    };
  }

  const cleanSubject = (params.subject || 'MotoSheba Notification').trim().slice(0, 200);
  const cleanText = (params.text || '').trim();
  const cleanHtml = params.html ? params.html : buildDefaultHtml(cleanSubject, cleanText);

  if (!cfg.hasLiveConfig) {
    if (config.isProduction) {
      return {
        ok: false,
        simulated: false,
        provider: 'resend',
        status: 'failed',
        error: 'RESEND_API_KEY is not configured in production',
      };
    }
    return {
      ok: true,
      simulated: true,
      provider: 'resend_local_simulation',
      status: 'simulated',
      to: toList,
      subject: cleanSubject,
      previewText: cleanText.slice(0, 280),
      providerMessageId: null,
      message: 'Email logged in local simulation mode (configure RESEND_API_KEY for live delivery).',
    };
  }

  const body: Record<string, any> = {
    from: cfg.fromEmail,
    to: toList,
    subject: cleanSubject,
    text: cleanText,
    html: cleanHtml,
  };
  const ccList = normalizeRecipients(params.cc);
  if (ccList.length) body.cc = ccList;
  const bccList = normalizeRecipients(params.bcc);
  if (bccList.length) body.bcc = bccList;
  const replyToList = normalizeRecipients(params.replyTo);
  if (replyToList.length) body.reply_to = replyToList.length > 1 ? replyToList : replyToList[0];
  if (params.tags?.length) body.tags = params.tags;

  const maxRetries = params.maxRetries ?? 2;
  let lastError = 'Unknown Resend error';

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(RESEND_API_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.RESEND_API_KEY.trim()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(12_000),
      });
      const data: Record<string, any> = await res.json().catch(() => ({}));
      if (res.ok && data.id) {
        return {
          ok: true,
          simulated: false,
          provider: 'resend',
          status: 'sent',
          deliveryState: 'accepted',
          providerMessageId: data.id,
          to: toList,
          subject: cleanSubject,
          message: 'Email accepted by Resend API',
        };
      }
      lastError = data.message || `Resend HTTP ${res.status}`;
      const isTransient = [429, 500, 502, 503, 504].includes(res.status);
      if (isTransient && attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
        continue;
      }
      break;
    } catch (err: any) {
      lastError = String(err?.message ?? err);
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
        continue;
      }
      break;
    }
  }

  return {
    ok: false,
    simulated: false,
    provider: 'resend',
    status: 'failed',
    error: lastError,
    to: toList,
    subject: cleanSubject,
  };
}

export function verifyResendWebhookSignature(
  payloadBytes: Buffer | Uint8Array | string,
  svixId: string | null,
  svixTimestamp: string | null,
  svixSignature: string | null,
  secret?: string | null,
  toleranceSeconds = 300
): boolean {
  const whSecret = (secret !== undefined && secret !== null ? secret : config.RESEND_WEBHOOK_SECRET).trim();
  if (!whSecret || !svixId || !svixTimestamp || !svixSignature) return false;

  const ts = Number(svixTimestamp);
  if (!Number.isInteger(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > toleranceSeconds) {
    return false;
  }

  const secretBody = whSecret.startsWith('whsec_') ? whSecret.slice(6) : whSecret;
  let keyBytes: Buffer;
  try {
    keyBytes = Buffer.from(secretBody, 'base64');
  } catch {
    return false;
  }

  const payloadBuf = typeof payloadBytes === 'string' ? Buffer.from(payloadBytes, 'utf-8') : Buffer.from(payloadBytes);
  const signedContent = Buffer.concat([Buffer.from(`${svixId}.${svixTimestamp}.`, 'utf-8'), payloadBuf]);
  const expectedSig = crypto.createHmac('sha256', keyBytes).update(signedContent).digest('base64');

  for (const part of svixSignature.split(' ')) {
    const idx = part.indexOf(',');
    if (idx === -1) continue;
    const version = part.slice(0, idx);
    const sig = part.slice(idx + 1);
    if (version === 'v1' && sig.length === expectedSig.length) {
      try {
        if (crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) {
          return true;
        }
      } catch {
        // continue
      }
    }
  }
  return false;
}
