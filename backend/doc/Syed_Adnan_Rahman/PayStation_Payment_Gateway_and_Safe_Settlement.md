# PayStation Payment Gateway & Safe Settlement (API Feature)

## A. Feature Information

- **Feature Name:** PayStation Payment Gateway & Safe Settlement (API Feature)
- **Responsible Member:** Syed Adnan Rahman
- **Brief Description:** Integrates the PayStation Bangladesh payment gateway across all monetized MotoSheba workflows (service invoices, appointment/booking/reservation deposits, B2B trade-credit repayments, used spare parts, insurance premiums, and finance fees). Provides rate-limited payment initiation, duplicate-payment prevention, automatic local sandbox simulator fallback, server-side transaction verification, webhook handling, atomic idempotent multi-module settlement (`propagate_paid_status`), printable receipts, and role-authorized refunds.
- **Current Implementation Status:** **Fully Implemented** (all 7 backend endpoints, PayStation API client with live/sandbox safety guard, local simulator fallback, atomic settlement across 7 payment purposes, notification dispatch, and 3 dedicated payment frontend pages are operational).
  - *Minor UI Note:* `payments.astro:10` checks `mode === 'paystation_sandbox_api'` for the status badge label, whereas `get_paystation_config()` returns `'paystation_api'` or `'local_sandbox_simulator'`.

---

## B. Backend API Documentation

All payment endpoints are registered under prefix `/api/payments` in `backend/app/modules/payments/router.py`, backed by `backend/app/integrations/paystation.py`.

### 1. List Payments
- **API / Function Name:** `list_payments`
- **HTTP Method / Route:** `GET /api/payments` (`backend/app/modules/payments/router.py`, lines 129–167)
- **Query Params:** `page` (`1–500`, default `1`), `limit` (`1–100`, default `20`), `status`, `purpose`.
- **Response (`200 OK`):** `{ "gateway": "paystation", "environment": "sandbox", "mode": "local_sandbox_simulator|paystation_api", "items": [...], "pagination": { "page", "limit", "total", "pages" } }`
- **Collections:** `payments`. **Auth:** `Depends(require_auth)` (`admin` sees all; others see own `userId`).

### 2. Initiate Payment Session
- **API / Function Name:** `initiate_payment`
- **HTTP Method / Route:** `POST /api/payments/initiate` (`201 Created`, lines 170–256)
- **Purpose & Functionality:** Generates a unique invoice (`MS-YYYYMMDD-XXXXXX`), prevents duplicate settlement (`409 Conflict` if `targetId` + `purpose` is already `paid`), and calls PayStation `/initiate-payment` (or returns `/payment-sandbox?invoice=...` in local simulator mode).
- **Request Body (JSON):** `purpose` (default `"service_invoice"`), `amount` (BDT `10–50,000,000`, required `>= 10`), `title`, `targetId`, `phone`, `address`.
- **Response (`201 Created`):** `{ "payment": {...}, "paymentUrl": "...", "mode": "...", "message": "..." }`
- **Collections:** `payments`, `auditLogs` (`payment.initiate`).
- **Auth & Rate Limit:** `Depends(require_auth)` + `enforce_rate_limit(request, "payments_initiate", window_ms=60_000, max_requests=20)`.

### 3. Local Sandbox Payment Simulator
- **API / Function Name:** `simulate_payment`
- **HTTP Method / Route:** `POST /api/payments/simulate` (lines 259–311)
- **Purpose & Functionality:** Completes a simulated checkout (`paid | failed | cancelled`) when PayStation credentials are not configured. Disabled (`403 Forbidden`) whenever `hasLiveCreds` is true.
- **Request Body (JSON):** `{ "invoiceNumber": "...", "outcome": "paid|failed|cancelled", "paymentMethod": "bKash|Nagad|Visa/Mastercard|Rocket" }`
- **Response (`200 OK`):** `{ "ok": true, "redirectUrl": "/payment-callback?invoice=...&status=...&trx_id=...", "trxId": "...", "status": "..." }`
- **Collections:** `payments`, `auditLogs` (`payment.simulate`). **Auth:** `Depends(require_auth)` (payer or `admin`).

### 4. Verify Transaction & Trigger Safe Settlement
- **API / Function Name:** `verify_payment`
- **HTTP Method / Route:** `GET /api/payments/verify` (lines 314–354)
- **Query Params:** `invoice` or `invoice_number` (required), `trx_id` (optional).
- **Purpose & Functionality:** Verifies transaction remotely against PayStation `/transaction-status` (if `hasLiveCreds`), updates `payments`, and runs idempotent `propagate_paid_status()` whenever `status == "paid"`.
- **Response (`200 OK`):** `{ "payment": {...}, "verifiedRemotely": bool }`
- **Auth:** Public (called by redirect callback page).

### 5. PayStation Server-to-Server Webhook
- **API / Function Name:** `paystation_webhook`
- **HTTP Method / Route:** `POST /api/payments/webhook` (lines 357–420)
- **Purpose & Functionality:** Accepts PayStation callback (`invoice_number` / `invoiceNumber` / `invoice`), ignores unverified payloads in local simulator mode, and in live/sandbox API mode re-verifies directly with PayStation `/transaction-status` before running `propagate_paid_status()`.
- **Collections:** `payments`, settled target collections, `auditLogs` (`payment.webhook_verified`).

### 6. Printable Payment Receipt
- **API / Function Name:** `get_payment_receipt`
- **HTTP Method / Route:** `GET /api/payments/receipt` (lines 423–464)
- **Query Params:** `invoice` or `invoiceNumber` (required).
- **Response (`200 OK`):** `{ "receipt": { "receiptNumber": "RCPT-...", "invoiceNumber", "trxId", "gateway", "environment", "mode", "status", "purpose", "title", "amount", "currency", "paymentMethod", "payer": { "name", "email", "phone" }, "refund", "issuedAt" } }`
- **Collections:** `payments`. **Auth:** `Depends(require_auth)` (payer or `admin`).

### 7. Process Refund
- **API / Function Name:** `refund_payment`
- **HTTP Method / Route:** `POST /api/payments/refund` (lines 467–524)
- **Request Body (JSON):** `{ "invoiceNumber": "...", "reason": "..." }`
- **Purpose & Functionality:** Refunds a `paid` transaction via PayStation `/refund-transaction` (or local simulator).
- **Collections:** `payments`, `invoices`/`appointments`/`bookings` (for garage ownership check), `auditLogs` (`payment.refund`).
- **Auth & Authorization:** `Depends(require_roles(["admin", "garage"]))`; garage users must pass `assert_garage_access()` on the linked invoice/appointment/booking.

### Atomic Idempotent Safe Settlement (`propagate_paid_status`, `payments/router.py:29–126`)
- **Concurrency Guard:** Executes `db["payments"].find_one_and_update({"_id": payment["_id"], "settledAt": None}, {"$set": {"settledAt": now, "updatedAt": now}})` so concurrent callback + webhook calls can never double-settle.
- **Target Module Settlement by `purpose`:**
  - `reservation_deposit` -> `reservations` (`depositPaid: true`, `status: "confirmed"`, appends timeline)
  - `garage_booking` -> `bookings` (`paymentStatus: "paid"`, `paidAt`)
  - `appointment_deposit` -> `appointments` (`depositPaid: true`, `depositInvoice`)
  - `service_invoice` -> `invoices` (`paymentStatus: "paid"`), `repairOrders` (`paymentStatus: "paid"`), + `recompute_garage_credit()`
  - `b2b_credit_repayment` -> `partsPurchaseOrders` (`paymentStatus: "paid"`), `garageCreditAccounts` (`$inc` `usedCreditBdt` / `availableCreditBdt`), `creditLedgerEntries` (insert repayment), + `recompute_garage_credit()`
  - `spare_parts` -> `usedParts` (`status: "sold"`, `paymentStatus: "paid"`)
  - `insurance_premium` / `finance_fee` -> `applications` (`paymentStatus: "paid"`)
- **Notification:** Calls `dispatch_notification(db, event_key="payment.verified", ...)`.

### External API Integration (`backend/app/integrations/paystation.py`)
- **Config (`app/core/config.py:39–43`):** `PAYSTATION_ENV` (`sandbox`), `PAYSTATION_BASE_URL` (`https://sandbox.paystation.com.bd`), `PAYSTATION_MERCHANT_ID`, `PAYSTATION_PASSWORD`, `PAYSTATION_PAY_WITH_CHARGE`.
- **Safety Guard (`paystation.py:22–24`):** Forces `SANDBOX_BASE` if `PAYSTATION_ENV == "sandbox"` and `base_url` does not contain `"sandbox"`.
- **HTTP Endpoints (`httpx.AsyncClient(timeout=15.0)`):** `POST /initiate-payment`, `POST /transaction-status`, `POST /refund-transaction`. Falls back automatically to `local_sandbox_simulator` when credentials are empty.

### How to Modify or Extend the API
- **Add a new payable module:** Add a new `purpose` branch inside `propagate_paid_status()` (`payments/router.py:29–126`) and link to `/payments?purpose=<new_purpose>&amount=...&targetId=...&title=...` from the frontend.
- **Important Considerations:** Never remove the `settledAt: None` atomic `find_one_and_update` guard or the server-side `/transaction-status` re-verification on webhooks.

---

## C. Frontend Page Documentation

| Page / Component | Exact File Location | Purpose & Key UI Elements | Backend APIs Used |
| :--- | :--- | :--- | :--- |
| **Payments & Receipts Portal** | `frontend/src/pages/payments.astro` | PayStation checkout initiation form (supports query prefill `?purpose=&title=&amount=&targetId=`), transaction history table, printable receipt modal, and admin/garage refund action. | `GET /api/payments`, `POST /api/payments/initiate`, `GET /api/payments/receipt?invoice=...`, `POST /api/payments/refund` |
| **PayStation Sandbox Simulator** | `frontend/src/pages/payment-sandbox.astro` | Hosted checkout simulator allowing channel selection (bKash, Nagad, Visa/Mastercard, Rocket) and outcome simulation (Paid / Failed / Cancelled). | `GET /api/payments/verify?invoice=...`, `POST /api/payments/simulate` |
| **Payment Callback Screen** | `frontend/src/pages/payment-callback.astro` | Post-checkout verification page reading `?invoice_number=` / `?invoice=` and `?trx_id=`, displaying verified payment & settlement confirmation. | `GET /api/payments/verify?invoice=...&trx_id=...` |

*(Also linked via deep-links `/payments?purpose=...` from `reservations.astro`, `used-parts.astro`, `booking.astro`, `customer-dashboard.astro`, `b2b-parts.astro`, `health-dashboard.astro`, and `my-applications.astro`.)*

---

## D. Backend-Frontend Connection

```text
Frontend Page (payments.astro -> PayStation / payment-sandbox.astro -> payment-callback.astro)
    │
    ▼
Alpine.js Controller + window.msApi (frontend/public/js/api.js)
    │  1. POST /api/payments/initiate -> redirects browser to paymentUrl
    │  2. Redirect back to /payment-callback -> GET /api/payments/verify?invoice=...&trx_id=...
    ▼
FastAPI Payments Router (backend/app/modules/payments/router.py)
    │  - Rate limit (20/min) + duplicate paid check (409)
    │  - PayStation API client (backend/app/integrations/paystation.py) [or local_sandbox_simulator]
    │  - Atomic idempotent settlement: propagate_paid_status() (settledAt: None lock)
    ▼
MongoDB Atlas & Downstream Services
    │  - Updates payments + target collection (invoices/repairOrders/reservations/bookings/appointments/partsPurchaseOrders/usedParts/applications)
    │  - Triggers recompute_garage_credit() (for service_invoice & b2b_credit_repayment)
    │  - Triggers dispatch_notification(event_key="payment.verified")
    ▼
JSON Response ({ payment, verifiedRemotely } / { receipt })
    │
    ▼
Frontend UI Update (Verified payment banner, updated payment history, and printable receipt modal)
```
