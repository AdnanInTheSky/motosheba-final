// src/lib/integrations/paystation.ts — PayStation payment gateway with sandbox safety guard
import crypto from 'node:crypto';
import { config } from '../config';

const LIVE_BASE = 'https://api.paystation.com.bd';
const SANDBOX_BASE = 'https://sandbox.paystation.com.bd';

export function getPaystationConfig() {
  let env = (config.PAYSTATION_ENV || 'sandbox').trim().toLowerCase();
  if (env !== 'live' && env !== 'production') {
    env = 'sandbox';
  }
  const defaultBase = env === 'live' || env === 'production' ? LIVE_BASE : SANDBOX_BASE;
  let baseUrl = (config.PAYSTATION_BASE_URL || defaultBase).trim().replace(/\/+$/, '');
  // Safety guard: never hit live endpoint while PAYSTATION_ENV=sandbox
  if (env === 'sandbox' && !baseUrl.toLowerCase().includes('sandbox')) {
    baseUrl = SANDBOX_BASE;
  }

  const merchantId = config.PAYSTATION_MERCHANT_ID.trim();
  const password = config.PAYSTATION_PASSWORD.trim();
  const hasLiveCreds = Boolean(merchantId && password);
  const appUrl = (config.APP_URL || 'http://localhost:4321').trim().replace(/\/+$/, '');

  return {
    env,
    baseUrl,
    merchantId,
    password,
    payWithCharge: String(config.PAYSTATION_PAY_WITH_CHARGE) === '1' ? '1' : '0',
    hasLiveCreds,
    mode: hasLiveCreds ? 'paystation_api' : 'local_sandbox_simulator',
    appUrl,
  };
}

export async function initiatePaystationPayment(params: {
  invoiceNumber: string;
  amount: number;
  custName: string;
  custPhone: string;
  custEmail: string;
  custAddress?: string;
  reference?: string;
  checkoutItems?: string;
  callbackUrl?: string | null;
}): Promise<Record<string, any>> {
  const cfg = getPaystationConfig();
  const cbUrl =
    params.callbackUrl ||
    `${cfg.appUrl}/payment-callback?invoice=${encodeURIComponent(params.invoiceNumber)}`;

  if (!cfg.hasLiveCreds) {
    return {
      ok: true,
      mode: 'local_sandbox_simulator',
      environment: cfg.env,
      invoiceNumber: params.invoiceNumber,
      paymentUrl: `/payment-sandbox?invoice=${encodeURIComponent(params.invoiceNumber)}`,
      message: 'PayStation credentials not configured; using local sandbox simulator.',
    };
  }

  const payload = {
    merchantId: cfg.merchantId,
    password: cfg.password,
    invoice_number: params.invoiceNumber,
    currency: 'BDT',
    payment_amount: String(Math.round(Number(params.amount))),
    pay_with_charge: cfg.payWithCharge,
    reference: String(params.reference ?? 'MotoSheba').slice(0, 120),
    cust_name: String(params.custName || 'MotoSheba Customer').slice(0, 120),
    cust_phone: String(params.custPhone || '01700000000').slice(0, 30),
    cust_email: String(params.custEmail || 'customer@motosheba.com').slice(0, 120),
    cust_address: String(params.custAddress || 'Dhaka, Bangladesh').slice(0, 200),
    callback_url: cbUrl,
    checkout_items: String(params.checkoutItems || 'MotoSheba Service').slice(0, 200),
  };

  try {
    const res = await fetch(`${cfg.baseUrl}/initiate-payment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });
    const data: Record<string, any> = await res.json().catch(() => ({}));
    if (String(data.status_code) === '200' && data.payment_url) {
      return {
        ok: true,
        mode: 'paystation_api',
        environment: cfg.env,
        invoiceNumber: params.invoiceNumber,
        paymentUrl: data.payment_url,
        raw: data,
      };
    }
    return {
      ok: false,
      mode: 'paystation_api',
      environment: cfg.env,
      error: data.message || `PayStation initiate failed (HTTP ${res.status})`,
      raw: data,
    };
  } catch (err: any) {
    return {
      ok: false,
      mode: 'paystation_api',
      environment: cfg.env,
      error: `PayStation network error: ${err?.message ?? err}`,
    };
  }
}

export async function verifyPaystationTransaction(invoiceNumber: string): Promise<Record<string, any>> {
  const cfg = getPaystationConfig();
  if (!cfg.hasLiveCreds) {
    return {
      ok: true,
      mode: 'local_sandbox_simulator',
      verifiedRemotely: false,
      invoiceNumber,
    };
  }

  try {
    const res = await fetch(`${cfg.baseUrl}/transaction-status`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        merchantId: cfg.merchantId,
      },
      body: JSON.stringify({ invoice_number: invoiceNumber }),
      signal: AbortSignal.timeout(15_000),
    });
    const data: Record<string, any> = await res.json().catch(() => ({}));
    const tx = data.data || {};
    const trxStatus = String(tx.trx_status ?? '').toLowerCase();
    let normalizedStatus = 'processing';
    if (['successful', 'success', 'paid'].includes(trxStatus)) normalizedStatus = 'paid';
    else if (['failed', 'fail'].includes(trxStatus)) normalizedStatus = 'failed';
    else if (['cancelled', 'canceled'].includes(trxStatus)) normalizedStatus = 'cancelled';

    return {
      ok: String(data.status_code) === '200',
      mode: 'paystation_api',
      verifiedRemotely: true,
      status: normalizedStatus,
      trxId: tx.trx_id || null,
      paymentMethod: tx.payment_method || null,
      paymentAmount: tx.payment_amount || null,
      raw: data,
    };
  } catch (err: any) {
    return {
      ok: false,
      mode: 'paystation_api',
      verifiedRemotely: false,
      error: `PayStation verification error: ${err?.message ?? err}`,
    };
  }
}

export async function refundPaystationTransaction(params: {
  invoiceNumber: string;
  trxId?: string | null;
  refundAmount?: number;
  reason?: string;
}): Promise<Record<string, any>> {
  const cfg = getPaystationConfig();
  if (!cfg.hasLiveCreds) {
    return {
      ok: true,
      mode: 'local_sandbox_simulator',
      refundId: `REF-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      status: 'refunded',
      message: 'Refund recorded via local PayStation sandbox simulator.',
    };
  }

  try {
    const res = await fetch(`${cfg.baseUrl}/refund-transaction`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        merchantId: cfg.merchantId,
      },
      body: JSON.stringify({
        merchantId: cfg.merchantId,
        password: cfg.password,
        invoice_number: params.invoiceNumber,
        trx_id: params.trxId || '',
        refund_amount: String(Math.round(Number(params.refundAmount ?? 0))),
        reason: String(params.reason ?? 'Authorized refund').slice(0, 200),
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const data: Record<string, any> = await res.json().catch(() => ({}));
    const ok = String(data.status_code) === '200' || String(data.status ?? '').toLowerCase() === 'success';
    return {
      ok,
      mode: 'paystation_api',
      refundId: data.data?.refund_id || `REF-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      status: ok ? 'refunded' : 'refund_failed',
      message: data.message || (ok ? 'Refund processed' : 'Refund request rejected by gateway'),
      raw: data,
    };
  } catch (err: any) {
    return {
      ok: false,
      mode: 'paystation_api',
      status: 'refund_failed',
      error: `PayStation refund network error: ${err?.message ?? err}`,
    };
  }
}
