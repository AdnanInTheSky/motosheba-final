# MotoSheba — Unified Full-Stack Astro + MongoDB Atlas Platform

MotoSheba is an automotive marketplace, workshop OS, digital 150-point vehicle inspection, financing/loan origination, insurance lifecycle, and B2B wholesale parts credit platform built as **one unified Astro 7 full-stack application** deployed on **Vercel Hobby** with **MongoDB Atlas**.

---

## Architecture Overview

```text
src/
  pages/
    index.astro                 # 54 frontend pages (Alpine.js + Tailwind + Ein UI)
    health.ts                   # GET /health
    sitemap.xml.js              # Prerendered XML sitemap
    ocr-assets-member-c/        # Prerendered Bengali/English Tesseract models
    api/                        # 86 Astro API route files (146 HTTP operations)
      auth/                     # Register, login, logout, profile (HS256 JWT + HttpOnly cookie)
      admin/                    # Audit logs, moderation queue, verification, users, BRTA SMS
      ai/                       # Bilingual OCR extraction, cross-check, human-review flags
      appointments/             # Slot availability, booking, Google Calendar v3 sync
      b2b/                      # Wholesale catalog, purchase orders, trade credit & repayment
      bookings/                 # Legacy garage bookings & verified service records
      claims.ts                 # Legacy claims
      compare.ts                # Vehicle comparison
      complaints.ts             # 30-day warranty complaints & credit impact
      digital-inspections/      # 150-point template, inspections, reports, A4 PDF export
      documents/                # Consented document upload signing (TTL)
      finance/                  # Deterministic EMI calculator
      garage-financing/         # Garage bank financing & operational evidence
      garages/                  # Garage directory & geolocation locator
      health/                   # Predictive vehicle health dashboard & odometer OCR
      inquiries.ts              # Buyer/seller inquiries
      inspections.ts            # Legacy vehicle inspections
      insurance/                # Compare, quick quote, quotes, policies, renewals, claims
      listings/                 # Multi-vendor vehicle marketplace & duplicate chassis detection
      matcher/                  # Rule-based financing & insurance eligibility matcher
      notifications/            # Multi-channel inbox, preferences, templates, retry, Resend webhook
      parts.ts                  # Used parts bidding marketplace
      payments/                 # PayStation initiate, sandbox simulator, verify, webhook, receipt, refund
      provider/                 # Bank/insurer underwriting queue & decisions
      providers.ts              # Partner lender/insurer directory
      quotations.ts             # Driver-proof repair quotations (4-digit SMS code)
      reservations/             # Vehicle test-drive / booking reservations
      sos.ts                    # Roadside SOS dispatch & technician tracking
      subscriptions.ts          # Monthly car wash & care subscriptions
      vehicle-loans/            # Vehicle-backed loan origination & ownership verification
      vehicles/                 # Vehicle digital passport & public redacted passport
      workshop/                 # 9-stage repair orders, job cards, labor/parts, invoices
  layouts/
    AppLayout.astro
  lib/
    config.ts                   # Server-only runtime environment configuration
    mongodb.ts                  # Serverless-safe pooled MongoDB Atlas manager (80 indexes)
    auth.ts                     # bcryptjs, HS256 JWT, HttpOnly cookies, RBAC, audit logging
    api-response.ts             # Unified JSON response & AppError handler
    validation.ts               # Input sanitization, clamping, EMI & insurance calculators
    file-validation.ts          # Attachment & data-URI validation (PDF/JPEG/PNG/WEBP <= 5MB)
    rate-limit.ts               # Sliding-window rate limiter
    integrations/               # BulkBDSMS, Resend, PayStation, Google Calendar/Maps/Vision
    domain/                     # Matcher, 150-pt inspection + pdf-lib PDF, OCR parser, health, B2B credit
  middleware.ts                 # Security headers (nosniff, SAMEORIGIN, Referrer-Policy)
public/
  js/api.js                     # Browser fetch wrapper & Alpine auth store
  images/                       # Static images
  robots.txt
astro.config.mjs                # output: 'server' + @astrojs/vercel (single bundled function)
```

---

## Local Development

### Prerequisites
- **Node.js 20+** (tested on Node 22 / 26)
- **MongoDB Atlas** cluster (or local MongoDB URI)

### Setup
1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env` and fill in `MONGODB_URI`, `MONGODB_DB`, and `JWT_SECRET`:
   ```bash
   cp .env.example .env
   ```
3. Start the unified dev server (frontend + all API routes on port `4321`):
   ```bash
   npm run dev
   ```
4. Open [http://localhost:4321](http://localhost:4321).

### Scripts
- `npm run dev` — Start Astro dev server on port 4321
- `npm run build` — Production build for Vercel (`.vercel/output`)
- `npm run check` — Run Astro diagnostics
- `npm test` — Run Vitest unit, integration, and API route verification suite

---

## MongoDB Atlas Configuration

1. Create a free **M0** (or higher) cluster in [MongoDB Atlas](https://cloud.mongodb.com).
2. Under **Database Access**, create a database user with `readWrite` permissions on the `motosheba` database.
3. Under **Network Access**, add `0.0.0.0/0` (Allow Access from Anywhere) so Vercel serverless functions can connect reliably.
4. Copy the Node.js connection string into `MONGODB_URI`:
   ```text
   mongodb+srv://<user>:<password>@<cluster>.mongodb.net/motosheba?retryWrites=true&w=majority
   ```
5. Indexes across all 51 collections are automatically verified on cold start via `src/lib/mongodb.ts`. Connection pooling is cached on `globalThis` for reuse across warm serverless invocations.

---

## Vercel Hobby Deployment (GitHub)

MotoSheba is configured with `@astrojs/vercel` and `output: 'server'` using Astro's default **single bundled serverless function** (`_render.func`, ~24 MB uncompressed). Static OCR traineddata models and `sitemap.xml` are prerendered onto Vercel's CDN.

1. Push this repository to GitHub.
2. In the [Vercel Dashboard](https://vercel.com/new), click **Add New Project** and import the repository.
3. Keep the root directory as `./` (framework preset: **Astro**, build command: `npm run build`).
4. Add the environment variables below under **Project Settings → Environment Variables**.
5. Click **Deploy**.

### Vercel Environment Variables

| Variable | Required | Scope | Description |
| :--- | :---: | :--- | :--- |
| `MONGODB_URI` | **Yes** | Production, Preview | MongoDB Atlas SRV connection string |
| `MONGODB_DB` | **Yes** | Production, Preview | Database name (default: `motosheba`) |
| `JWT_SECRET` | **Yes** | Production, Preview | Strong random secret (32+ chars) for HS256 JWT signing |
| `APP_URL` | **Yes** | Production | Public HTTPS URL (e.g. `https://motosheba.vercel.app`) |
| `SITE_URL` | Optional | Production | Canonical URL for `sitemap.xml` |
| `ENVIRONMENT` | **Yes** | Production | Set to `production` to enable `Secure` HttpOnly cookies |
| `PAYSTATION_ENV` | Optional | Production, Preview | `sandbox` (default) or `live` |
| `PAYSTATION_BASE_URL` | Optional | Production, Preview | PayStation API base URL |
| `PAYSTATION_MERCHANT_ID` | Optional | Production, Preview | Leave blank to use built-in `/payment-sandbox` simulator |
| `PAYSTATION_PASSWORD` | Optional | Production, Preview | PayStation merchant password |
| `PAYSTATION_PAY_WITH_CHARGE` | Optional | Production, Preview | `0` or `1` |
| `RESEND_API_KEY` | Optional | Production | Resend API key for live email delivery |
| `RESEND_FROM_EMAIL` | Optional | Production | Verified sender (e.g. `MotoSheba <no-reply@motosheba.com>`) |
| `RESEND_WEBHOOK_SECRET` | Optional | Production | Svix `whsec_...` secret for `/api/notifications/webhooks/resend` |
| `BULKBDSMS_API_KEY` | Optional | Production | BulkBDSMS API key for live Bangladesh SMS |
| `BULKBDSMS_SENDER_ID` | Optional | Production | Approved BulkBDSMS sender ID |
| `GOOGLE_CALENDAR_CLIENT_ID` | Optional | Production | Google Calendar API v3 OAuth client ID |
| `GOOGLE_CALENDAR_CLIENT_SECRET` | Optional | Production | Google Calendar API v3 OAuth client secret |
| `GOOGLE_CALENDAR_REFRESH_TOKEN` | Optional | Production | Google Calendar OAuth refresh token |
| `GOOGLE_CALENDAR_ID` | Optional | Production | Target calendar ID (default: `primary`) |
| `GOOGLE_MAPS_API_KEY` | Optional | Production | Google Maps Geocoding key (falls back to BD gazetteer) |
| `GOOGLE_VISION_API_KEY` | Optional | Production | Google Cloud Vision API key for odometer OCR |

> **Vercel Hobby Limits Reminder:** While bundling into a single serverless function satisfies the Hobby function-count limit (1 of 12), Vercel Hobby still enforces execution duration, memory, and bandwidth limits per invocation.

---

## Testing Deployed APIs

Replace `https://<your-app>.vercel.app` with your deployment URL:

```bash
# 1. Database & service health
curl https://<your-app>.vercel.app/api/health

# 2. Public EMI calculator
curl -X POST https://<your-app>.vercel.app/api/finance/calculate \
  -H "Content-Type: application/json" \
  -d '{"vehiclePrice":2000000,"downPayment":400000,"annualRatePct":11.5,"termMonths":60}'

# 3. Public subscription plans
curl "https://<your-app>.vercel.app/api/subscriptions?plansOnly=true"

# 4. Verify auth guard (expects 401 with {"error":"Authentication required"})
curl -i https://<your-app>.vercel.app/api/auth/me

# 5. Register & persist HttpOnly cookie
curl -i -c cookies.txt -X POST https://<your-app>.vercel.app/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"test@motosheba.com","password":"password123","name":"Test User","role":"buyer"}'

# 6. Authenticated profile check
curl -b cookies.txt https://<your-app>.vercel.app/api/auth/me
```

---

## Final Deployment Checklist

- [ ] MongoDB Atlas cluster created, database user configured, and `0.0.0.0/0` IP allowlist added
- [ ] `MONGODB_URI`, `MONGODB_DB`, `JWT_SECRET`, `APP_URL`, and `ENVIRONMENT=production` set in Vercel
- [ ] Optional third-party credentials configured (or left blank for sandbox/fallback modes where appropriate)
- [ ] `GET /api/health` returns `200 OK` with `"ok": true`
- [ ] User registration, login, and `/api/auth/me` session persistence verified over HTTPS
- [ ] Frontend pages load without console errors and call relative `/api/*` routes directly
