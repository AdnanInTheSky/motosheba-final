// src/lib/integrations/bulksmsbd.ts — BulkBDSMS gateway with local simulation fallback
import { config } from '../config';

const BULKSMSBD_ENDPOINT = 'https://bulksmsbd.net/api/smsapi';

const BULKSMSBD_ERROR_CODES: Record<number, string> = {
  202: 'SMS Submitted Successfully',
  1001: 'Invalid Number',
  1002: 'Sender ID not correct / disabled',
  1003: 'Required fields missing',
  1005: 'Internal Error',
  1006: 'Balance Validity Not Available',
  1007: 'Balance Insufficient',
  1011: 'User ID not found',
  1012: 'Masking SMS must be sent in Bengali',
  1031: 'Account Not Verified',
  1032: 'IP Not Whitelisted',
};

export function getSmsConfig() {
  const apiKey = config.BULKBDSMS_API_KEY.trim();
  const senderId = config.BULKBDSMS_SENDER_ID.trim();
  const hasLive = Boolean(apiKey && senderId);
  return {
    provider: 'bulkbdsms',
    hasLiveConfig: hasLive,
    mode: hasLive ? 'live_bulkbdsms' : 'local_simulation',
  };
}

export function normalizeBdPhone(raw: unknown): string | null {
  if (!raw) return null;
  const digits = String(raw).replace(/\D/g, '');
  if (/^8801[3-9]\d{8}$/.test(digits)) return digits;
  if (/^01[3-9]\d{8}$/.test(digits)) return `88${digits}`;
  if (/^1[3-9]\d{8}$/.test(digits)) return `880${digits}`;
  return null;
}

export async function sendSms(
  number: unknown,
  message: string,
  maxRetries = 1
): Promise<Record<string, any>> {
  const normalized = normalizeBdPhone(number);
  if (!normalized) {
    return {
      ok: false,
      simulated: false,
      code: 1001,
      message: 'Invalid Bangladesh phone number (expected 01XXXXXXXXX or 8801XXXXXXXXX)',
    };
  }

  const text = String(message ?? '').trim().slice(0, 480);
  if (!text) {
    return {
      ok: false,
      simulated: false,
      code: 1003,
      message: 'SMS message text is required',
    };
  }

  const apiKey = config.BULKBDSMS_API_KEY.trim();
  const senderId = config.BULKBDSMS_SENDER_ID.trim();

  if (!apiKey || !senderId) {
    if (config.isProduction) {
      console.error('[BulkBDSMS] Credentials missing in production.');
      return {
        ok: false,
        simulated: false,
        code: 1003,
        message: 'BulkBDSMS credentials not configured in production',
      };
    }
    return {
      ok: true,
      simulated: true,
      code: 202,
      number: normalized,
      previewText: text,
      message:
        'SMS logged in local simulation mode (configure BULKBDSMS_API_KEY & BULKBDSMS_SENDER_ID for live delivery)',
    };
  }

  const form = new URLSearchParams({
    api_key: apiKey,
    type: 'text',
    number: normalized,
    senderid: senderId,
    message: text,
  });

  let lastErr = 'Network error contacting BulkBDSMS';
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(BULKSMSBD_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        signal: AbortSignal.timeout(10_000),
      });
      const rawText = await res.text();
      let data: Record<string, any> = { raw: rawText };
      try {
        data = JSON.parse(rawText);
      } catch {
        // keep raw
      }
      const rawCode = data.response_code;
      const parsedCode = rawCode !== undefined && rawCode !== null ? Number(rawCode) : res.status;
      const code = Number.isFinite(parsedCode) ? parsedCode : res.status;
      const ok = code === 202;
      return {
        ok,
        simulated: false,
        code,
        number: normalized,
        message:
          BULKSMSBD_ERROR_CODES[code] ||
          data.error_message ||
          data.success_message ||
          `Gateway response ${code}`,
        raw: data,
      };
    } catch (err: any) {
      lastErr = String(err?.message ?? err);
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
    }
  }

  return {
    ok: false,
    simulated: false,
    code: 1005,
    number: normalized,
    message: lastErr,
  };
}
