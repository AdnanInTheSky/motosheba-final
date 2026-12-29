// src/lib/config.ts — Runtime environment configuration (server-only)

function envStr(key: string, fallback = ''): string {
  const val = process.env[key];
  return typeof val === 'string' && val.length > 0 ? val : fallback;
}

export const config = {
  get MONGODB_URI() {
    return envStr('MONGODB_URI', '');
  },
  get MONGODB_DB() {
    return envStr('MONGODB_DB', 'motosheba');
  },
  get JWT_SECRET() {
    return envStr('JWT_SECRET', 'motosheba_dev_jwt_secret_2026');
  },
  get APP_URL() {
    const explicit = envStr('APP_URL', '');
    if (explicit) return explicit;
    const vercelUrl = envStr('VERCEL_URL', '');
    if (vercelUrl) return `https://${vercelUrl}`;
    return 'http://localhost:4321';
  },
  get ENVIRONMENT() {
    return envStr('ENVIRONMENT', envStr('NODE_ENV', 'development'));
  },
  get isProduction() {
    const e = this.ENVIRONMENT.toLowerCase();
    return e === 'production' || e === 'prod';
  },

  // Google Calendar API v3
  get GOOGLE_CALENDAR_CLIENT_ID() {
    return envStr('GOOGLE_CALENDAR_CLIENT_ID', '');
  },
  get GOOGLE_CALENDAR_CLIENT_SECRET() {
    return envStr('GOOGLE_CALENDAR_CLIENT_SECRET', '');
  },
  get GOOGLE_CALENDAR_REFRESH_TOKEN() {
    return envStr('GOOGLE_CALENDAR_REFRESH_TOKEN', '');
  },
  get GOOGLE_CALENDAR_ID() {
    return envStr('GOOGLE_CALENDAR_ID', 'primary');
  },

  // Google Maps Platform
  get GOOGLE_MAPS_API_KEY() {
    return envStr('GOOGLE_MAPS_API_KEY', '');
  },

  // BulkBDSMS
  get BULKBDSMS_API_KEY() {
    return envStr('BULKBDSMS_API_KEY', '');
  },
  get BULKBDSMS_SENDER_ID() {
    return envStr('BULKBDSMS_SENDER_ID', '');
  },

  // Resend Email
  get RESEND_API_KEY() {
    return envStr('RESEND_API_KEY', '');
  },
  get RESEND_FROM_EMAIL() {
    return envStr('RESEND_FROM_EMAIL', 'MotoSheba <no-reply@motosheba.com>');
  },
  get RESEND_WEBHOOK_SECRET() {
    return envStr('RESEND_WEBHOOK_SECRET', '');
  },

  // PayStation Payment Gateway
  get PAYSTATION_ENV() {
    return envStr('PAYSTATION_ENV', 'sandbox');
  },
  get PAYSTATION_BASE_URL() {
    return envStr('PAYSTATION_BASE_URL', 'https://sandbox.paystation.com.bd');
  },
  get PAYSTATION_MERCHANT_ID() {
    return envStr('PAYSTATION_MERCHANT_ID', '');
  },
  get PAYSTATION_PASSWORD() {
    return envStr('PAYSTATION_PASSWORD', '');
  },
  get PAYSTATION_PAY_WITH_CHARGE() {
    return envStr('PAYSTATION_PAY_WITH_CHARGE', '0');
  },

  // Google Cloud Vision (Odometer OCR)
  get GOOGLE_VISION_API_KEY() {
    return envStr('GOOGLE_VISION_API_KEY', '');
  },
};
