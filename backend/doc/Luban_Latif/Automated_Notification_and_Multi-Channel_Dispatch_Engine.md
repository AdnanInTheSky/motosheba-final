# Automated Notification & Multi-Channel Dispatch Engine (API Feature)

## A. Feature Information

- **Feature Name:** Automated Notification & Multi-Channel Dispatch Engine (API Feature)
- **Responsible Member:** Luban Latif
- **Brief Description:** Centralized multi-channel notification engine supporting In-App alerts, SMS delivery via BulkBDSMS, and transactional HTML emails via Resend. Features 13 default event templates with database-backed admin overrides, per-user channel and category preferences, `dedupeKey` idempotency, admin failed-delivery retries, Svix-verified Resend delivery webhooks, automated BRTA expiry SMS alerts, and live event hooks across 5 backend modules.
- **Current Implementation Status:** **Fully Implemented** (backend dispatch engine, BulkBDSMS integration, Resend SDK integration, webhook verification, admin SMS/BRTA scanner, and frontend dashboards are live).
  - *Known Minor UI/Backend Mismatches:*
    1. `frontend/src/pages/customer-dashboard.astro` displays `n.body`, whereas `dispatch_notification()` (`notifications/service.py`) stores the notification text in `message` (body text renders blank in the customer list).
    2. `frontend/src/pages/admin-hub.astro` displays `providers.sms` and `providers.email` directly as text, whereas `GET /api/notifications` returns config objects (`{ provider, hasLiveConfig, mode }`), causing `[object Object]` in status badges.
    3. `admin-hub.astro` reads `t.source || 'default'`, whereas `GET /api/notifications/templates` returns `isDefault: true | false`.
    4. `admin-operations.astro` expects BRTA scan result items `{ vehicleId, registration, phone, expiring, message }`, whereas `POST /api/admin/sms?action=brta-alerts` returns `{ registrationNumber, ok, simulated }`.
    5. UI labels in `customer-dashboard.astro` and `admin-hub.astro` say "SMTP Email", whereas the backend actually dispatches email via **Resend**.
    6. `frontend/src/layouts/AppLayout.astro` does **not** render a navbar notification bell/unread badge; notifications are accessed inside `/customer-dashboard` and `/admin-hub`.

---

## B. Backend API Documentation

Notification routes live in `backend/app/modules/notifications/router.py` (prefix `/api/notifications`), backed by `backend/app/modules/notifications/service.py`, `backend/app/integrations/bulksmsbd.py`, and `backend/app/integrations/resend.py`. Admin SMS operations live in `backend/app/modules/admin/router.py`.

### 1. List Notifications
- **API / Function Name:** `list_notifications`
- **HTTP Method:** `GET`
- **Full Route:** `/api/notifications`
- **Source File:** `backend/app/modules/notifications/router.py` (lines 25–73)
- **Purpose & Functionality:** Returns paginated notification logs for the authenticated user (or system-wide logs when `all=true` is passed by an `admin`), along with unread count and live provider status metadata.
- **Request Parameters (Query):** `page` (`int`, default `1`), `limit` (`int`, default `25`, `1–100`), `all` (`str | None`), `channel` (`str | None`: `in_app | sms | email`), `status` (`str | None`).
- **Response Structure (`200 OK`):**
  ```json
  {
    "items": [{ "_id": "...", "eventKey": "...", "channel": "sms", "status": "sent", "subject": "...", "message": "...", "read": false }],
    "unreadCount": 3,
    "providers": { "sms": { "provider": "bulksmsbd", "hasLiveConfig": false, "mode": "local_simulation" }, "email": { "provider": "resend", "hasLiveConfig": false, "mode": "resend_local_simulation" } },
    "pagination": { "page": 1, "limit": 25, "total": 12, "pages": 1 }
  }
  ```
- **Database Collections:** `notifications`
- **Auth & Authorization:** `Depends(require_auth)` (`all=true` restricted to `admin`).

### 2. Mark Notifications Read
- **API / Function Name:** `mark_notifications_read`
- **HTTP Method:** `PATCH`
- **Full Route:** `/api/notifications`
- **Source File:** `backend/app/modules/notifications/router.py` (lines 76–97)
- **Request Body (JSON):** `{ "markAllRead": true }` OR `{ "id": "<ObjectId>" }`.
- **Response Structure (`200 OK`):** `{ "ok": true }`
- **Database Collections:** `notifications`
- **Auth & Authorization:** `Depends(require_auth)`.

### 3. Get & Update Notification Preferences
- **Endpoints (`backend/app/modules/notifications/router.py`):**
  - `GET /api/notifications/preferences` — `get_preferences` (lines 100–106, `require_auth`): Returns `{ "preferences": { smsEnabled, emailEnabled, inAppEnabled, categories: { appointments, repairs, financing, insurance, payments, garage_ops } } }` (all default `true`).
  - `PATCH /api/notifications/preferences` — `update_preferences` (lines 109–135, `require_auth`): Upserts `smsEnabled`, `emailEnabled`, `inAppEnabled`, and `categories`. Returns `{ "ok": true, "preferences": {...} }`.
- **Database Collections:** `notificationPreferences`

### 4. Retry Failed Notification
- **API / Function Name:** `retry_failed_notification`
- **HTTP Method:** `POST`
- **Full Route:** `/api/notifications/retry`
- **Source File:** `backend/app/modules/notifications/router.py` (lines 138–159)
- **Request Body (JSON):** `{ "id": "<ObjectId>" }` (or `notificationId`).
- **Response Structure (`200 OK`):** `{ "ok": true, "item": {...} }`
- **Database Collections:** `notifications`, `auditLogs` (`notification.retry`)
- **Auth & Authorization:** `Depends(require_roles(["admin"]))`. Calls `retry_notification()` in `notifications/service.py`.

### 5. List & Upsert Notification Templates
- **Endpoints (`backend/app/modules/notifications/router.py`):**
  - `GET /api/notifications/templates` — `list_templates` (lines 162–177, `require_roles(["admin"])`): Merges `DEFAULT_TEMPLATES` (13 keys) with database overrides in `notificationTemplates`. Returns `{ "items": [...] }` (each includes `isDefault: bool`).
  - `POST / PATCH /api/notifications/templates` — `upsert_template` (lines 180–213, `require_roles(["admin"])`): Body `{ "eventKey", "category", "subject", "sms", "email", "active" }`. Upserts template override and logs `notification.template_upsert`.
- **Database Collections:** `notificationTemplates`, `auditLogs`

### 6. Resend Delivery Webhook
- **API / Function Name:** `resend_webhook`
- **HTTP Method:** `POST`
- **Full Route:** `/api/notifications/webhooks/resend`
- **Source File:** `backend/app/modules/notifications/router.py` (lines 216–258)
- **Purpose & Functionality:** Verifies Svix webhook headers (`svix-id`, `svix-timestamp` within 300s, `svix-signature` HMAC-SHA256 using `whsec_` base64-decoded `RESEND_WEBHOOK_SECRET`), then updates matching `notifications` document (`providerMessageId == data.email_id`) mapping `email.delivered -> delivered`, `email.bounced -> bounced`, `email.complained -> complained`, `email.delivery_delayed -> delayed`.
- **Response Structure (`200 OK`):** `{ "ok": true, "eventType": "email.delivered" }` (returns `401` on invalid signature).
- **Database Collections:** `notifications`

### 7. Admin Manual SMS & BRTA Expiry Alerts
- **API / Function Name:** `admin_sms`
- **HTTP Method:** `POST`
- **Full Route:** `/api/admin/sms`
- **Source File:** `backend/app/modules/admin/router.py` (lines 201–283)
- **Query Param:** `action` (`"manual"` default, or `"brta-alerts"`).
  - `action=brta-alerts`: Scans `vehicles` for Tax Token, Fitness, or Insurance expiring within `-5..15` days (respecting a 7-day cooldown via `lastExpiryAlertSentAt`), sends BulkBDSMS to owner's phone, returns `{ "ok": true, "scanned", "matched", "sent", "results": [{ "registrationNumber", "ok", "simulated" }] }`.
  - `action=manual`: Body `{ "number": "017...", "message": "..." }`. Sends direct SMS via `send_sms()`, returns `{ "ok": true, "number", "simulated", "message" }` (or `502` on failure).
- **Database Collections:** `vehicles`, `users`, `auditLogs` (`admin.brta_sms_alerts` / `admin.sms_manual`)
- **Auth & Authorization:** `Depends(require_roles(["admin"]))`.

### Core Dispatch Service & External Integrations
- **`backend/app/modules/notifications/service.py`:**
  - `DEFAULT_TEMPLATES`: 13 event keys (`appointment.confirmed`, `appointment.modified`, `appointment.cancelled`, `appointment.incoming_garage`, `repair_order.status_changed`, `garage_financing.status_changed`, `vehicle_loan.status_changed`, `insurance.renewal_reminder`, `insurance.claim_status_changed`, `payment.verified`, `b2b_credit.due_soon_3d`, `b2b_credit.due_today`, `b2b_credit.overdue`).
  - `dispatch_notification(db, *, event_key, event_id, user_id, phone, email, data, channels)`: Resolves contact info from `users`, enforces unique `dedupeKey` idempotency, honors `notificationPreferences` (`skipped_preference`), dispatches across `in_app`, `sms`, and `email`, and logs each channel attempt in `notifications`.
  - **Internal Callers (Shared Service):** `appointments/router.py`, `finance/router.py`, `insurance/router.py`, `payments/router.py`, and `workshop/router.py`.
- **`backend/app/integrations/bulksmsbd.py`:** Calls `https://bulksmsbd.net/api/smsapi` via HTTP POST, normalizes BD numbers (`01[3-9]... -> 8801...`), maps 11 response codes (`202` = success), retries once on network error, and falls back to `local_simulation` in non-production when `BULKBDSMS_API_KEY`/`BULKBDSMS_SENDER_ID` are unset (refuses simulation in production). Also called directly by `garages/router.py` (quotations & SOS) and `admin/router.py`.
- **`backend/app/integrations/resend.py`:** Uses the official `resend` Python SDK via `asyncio.to_thread(resend.Emails.send, params)` with branded HTML templates, exponential backoff retries (up to 2 on 429/5xx/timeout), `resend_local_simulation` fallback in non-production, and `verify_resend_webhook_signature()`.

### How to Modify or Extend the API
- **Add a new notification event:** Add an entry to `DEFAULT_TEMPLATES` in `backend/app/modules/notifications/service.py` with `category`, `subject`, `sms`, and `email` strings using `{{variable}}` placeholders, then call `await dispatch_notification(db, event_key="...", ...)` from the triggering router.
- **Important Considerations:** `notifications.dedupeKey` has a unique sparse index (`backend/app/core/database.py`); always pass a deterministic `event_id` so retries don't spam users, and vary `event_id` when multiple status transitions occur on the same entity. In production (`ENVIRONMENT=production`), both BulkBDSMS and Resend refuse local simulation and require real API keys.

---

## C. Frontend Page Documentation

| Page / Component | Exact File Location | Purpose & Key UI Elements | Backend APIs Used |
| :--- | :--- | :--- | :--- |
| **Customer Dashboard (Alerts Tab)** | `frontend/src/pages/customer-dashboard.astro` | Tab 3 ("Loans, Insurance & Alerts") displays notification history, channel/category preference toggles, and "Mark all read" button (`customerDash()`). | `GET /api/notifications`, `PATCH /api/notifications`, `GET /api/notifications/preferences`, `PATCH /api/notifications/preferences` |
| **Admin Hub (Logs & Templates)** | `frontend/src/pages/admin-hub.astro` | System-wide notification delivery logs table with "Retry" button on failed entries, plus inline template editor for all event keys (`adminHub()`). | `GET /api/notifications?all=true&limit=50`, `POST /api/notifications/retry`, `GET /api/notifications/templates`, `POST /api/notifications/templates` |
| **Admin Operations (SMS & BRTA)** | `frontend/src/pages/admin-operations.astro` | One-click BRTA 15-day document expiry SMS scanner and manual SMS dispatch form (`adminOps()`). | `POST /api/admin/sms?action=brta-alerts`, `POST /api/admin/sms` |

### How to Modify Frontend Integration
- Fix `customer-dashboard.astro` to render `n.message` instead of `n.body`.
- Fix `admin-hub.astro` to render `providers.sms?.mode` / `providers.email?.mode` instead of raw objects, and `t.isDefault ? 'default' : 'custom'` instead of `t.source`.
- Fix `admin-operations.astro` to read `r.registrationNumber` and `r.simulated` from the BRTA response.

---

## D. Backend-Frontend Connection

```text
Frontend Page (customer-dashboard.astro, admin-hub.astro, admin-operations.astro)
    │
    ▼
Alpine.js Controller + window.msApi (frontend/public/js/api.js)
    │  GET/PATCH /api/notifications, /preferences, /templates, POST /retry, POST /api/admin/sms
    ▼
FastAPI Routers (notifications/router.py, admin/router.py) & Triggering Routers (appointments, finance, insurance, payments, workshop)
    │
    ▼
Dispatch Engine (backend/app/modules/notifications/service.py)
    │  - Resolves template (notificationTemplates override -> DEFAULT_TEMPLATES)
    │  - Checks notificationPreferences & dedupeKey idempotency
    ▼
External Services & Database
    │  - In-App -> MongoDB Atlas (notifications)
    │  - SMS -> BulkBDSMS API (backend/app/integrations/bulksmsbd.py)
    │  - Email -> Resend SDK (backend/app/integrations/resend.py) + Svix Webhook (/webhooks/resend)
    ▼
JSON Response ({ items, unreadCount, providers, preferences } / { ok, item })
    │
    ▼
Frontend UI Update (Notification list, preference checkboxes, delivery log table, and SMS dispatch status)
```
