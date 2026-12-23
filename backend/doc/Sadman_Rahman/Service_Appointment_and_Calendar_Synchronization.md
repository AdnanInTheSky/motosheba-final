# Service Appointment & Calendar Synchronization (API Feature)

## A. Feature Information

- **Feature Name:** Service Appointment & Calendar Synchronization (API Feature)
- **Responsible Member:** Sadman Rahman
- **Brief Description:** Real-time workshop appointment scheduling with live service-bay and mechanic slot availability, HTTP 409 double-booking conflict protection, automatic Repair Order and Vehicle Job Card creation on confirmation, two-way Google Calendar API v3 synchronization (with automatic Mock Sandbox Adapter fallback), and multi-channel notifications for customers and garages.
- **Current Implementation Status:** **Fully Implemented** (slot computation, lazy default bay/mechanic seeding, conflict detection, Google Calendar v3 OAuth2 sync + mock fallback, repair-order auto-creation, and frontend booking/portal flows are all live).
  - *Important Security & UI Field-Mismatch Notes:*
    1. **Security note (`appointments/router.py:209` + `google_calendar.py:18–30`):** `GET /api/appointments` returns `get_google_calendar_config()` directly in JSON, which includes `clientSecret` and `refreshToken` if configured in `.env`. Strip secret keys before returning `calendarConfig` to clients.
    2. `booking.astro` reads `b._id` and `m._id` on `availableBays` / `availableMechanics`, whereas `GET /api/appointments/slots` returns `id` (not `_id`).
    3. `booking.astro`, `customer-dashboard.astro`, and `workshop-portal.astro` read `calendarSync?.status`, whereas the backend stores flat fields `calendarSyncStatus`, `calendarEventId`, and `calendarMode`.
    4. `customer-dashboard.astro` checks `a.depositStatus`, whereas the backend stores boolean `depositPaid`.
    5. `workshop-portal.astro` assigns `a.calendarConfig` (an object) to `calendarMode` instead of `a.calendarConfig?.mode`.

---

## B. Backend API Documentation

All appointment endpoints are registered under prefix `/api/appointments` in `backend/app/modules/appointments/router.py`, backed by `backend/app/integrations/google_calendar.py`.

### 1. Get Real-Time Available Slots
- **API / Function Name:** `get_appointment_slots`
- **HTTP Method / Route:** `GET /api/appointments/slots` (`backend/app/modules/appointments/router.py`, lines 119–156)
- **Purpose & Functionality:** Returns 8 hourly slots (`09:00`–`18:00`, excluding `13:00–14:00`) for a garage and date with per-slot available bays and mechanics. Lazily calls `ensure_garage_resources()` (lines 38–64) to seed 3 default `serviceBays` (`BAY-1..3`) and 2 default `mechanics` if the garage has none.
- **Request Parameters (Query):** `garageId` (`str`, required), `date` (`YYYY-MM-DD`, defaults to today UTC).
- **Response Structure (`200 OK`):**
  ```json
  {
    "garage": {}, "date": "2026-12-23", "bays": [], "mechanics": [],
    "slots": [{ "startTime": "09:00", "endTime": "10:00", "available": true, "availableBayCount": 3, "availableMechanicCount": 2, "availableBays": [{ "id": "...", "name": "...", "code": "BAY-1" }], "availableMechanics": [{ "id": "...", "name": "...", "specialty": "..." }] }]
  }
  ```
- **Database Collections:** `garages`, `serviceBays`, `mechanics`, `appointments`
- **Auth & Authorization:** Public.

### 2. List Appointments
- **API / Function Name:** `list_appointments`
- **HTTP Method / Route:** `GET /api/appointments` (lines 159–212)
- **Query Params:** `page` (default `1`), `limit` (default `20`, max `100`), `garageId`, `date`, `status`.
- **Response Structure (`200 OK`):** `{ "items": [...], "pagination": { "page", "limit", "total", "pages" }, "calendarConfig": {...} }`
- **Database Collections:** `appointments`, `garages`, `mechanics` (via `get_accessible_garage_ids`)
- **Auth & Authorization:** `Depends(require_auth)` (customers see own; `garage`/`mechanic` see accessible garages; `admin` sees all).

### 3. Create Appointment & Sync Calendar
- **API / Function Name:** `create_appointment`
- **HTTP Method / Route:** `POST /api/appointments` (`201 Created`, lines 215–363)
- **Purpose & Functionality:** Validates bay and mechanic availability (`409 Conflict` on overlap), inserts `appointments` document, syncs event to Google Calendar (or mock adapter) and upserts `calendarEvents`, automatically creates a `repairOrders` + `vehicleJobCards` record when `confirmImmediately` is true (default), and dispatches `appointment.confirmed` (to customer) and `appointment.incoming_garage` (to garage owner) notifications.
- **Request Body (JSON):** `garageId` (req), `date` (req), `startTime` (req), `endTime`, `bayId`, `mechanicId`, `vehicleId`, `vehicleInfo`, `serviceName`, `price`, `depositAmount`, `phone`, `notes`, `confirmImmediately` (default `true`).
- **Response Structure (`201 Created`):** `{ "item": { ... }, "repairOrder": { ... } | null }`
- **Database Collections:** `garages`, `serviceBays`, `mechanics`, `appointments`, `calendarEvents`, `repairOrders`, `vehicleJobCards`, `notifications`, `auditLogs`
- **Auth & Authorization:** `Depends(require_auth)`.
- **External & Internal Integrations:** `create_calendar_event()` (`app/integrations/google_calendar.py`), `dispatch_notification()` (`app/modules/notifications/service.py`).

### 4. Get Single Appointment
- **API / Function Name:** `get_appointment`
- **HTTP Method / Route:** `GET /api/appointments/{id}` (lines 366–380)
- **Response (`200 OK`):** `{ "item": { ... }, "calendarEvent": { ... } | null }`
- **Database Collections:** `appointments`, `calendarEvents`
- **Auth & Authorization:** `Depends(require_auth)` (customer or `assert_garage_access`).

### 5. Modify, Resync, or Cancel Appointment
- **API / Function Name:** `update_appointment`
- **HTTP Method / Route:** `PATCH /api/appointments/{id}` (lines 383–529)
- **Request Body (`action`):**
  - `action: "cancel"` — cancels appointment, calls `delete_calendar_event()`, updates `calendarEvents`, dispatches `appointment.cancelled`.
  - `action: "resync"` — calls `update_calendar_event()` (or `create_calendar_event()` if missing `calendarEventId`), returns `{ "item", "syncResult" }`.
  - `action: "modify"` (default) — reschedules `date`/`startTime`/`endTime`/`bayId`/`mechanicId`/`status` with `409` conflict check, calls `update_calendar_event()`, auto-creates repair order if moved to `"confirmed"`, dispatches `appointment.modified`.
- **Database Collections:** `appointments`, `garages`, `calendarEvents`, `repairOrders`, `vehicleJobCards`, `notifications`, `auditLogs`
- **Auth & Authorization:** `Depends(require_auth)` (customer or `assert_garage_access`).

### External API Integration (`backend/app/integrations/google_calendar.py`, lines 1–231)
- Uses OAuth2 refresh token flow (`POST https://oauth2.googleapis.com/token`) and Google Calendar v3 (`https://www.googleapis.com/calendar/v3/calendars/{calendarId}/events`) in `Asia/Dhaka` (`+06:00`).
- If `GOOGLE_CALENDAR_CLIENT_ID`, `GOOGLE_CALENDAR_CLIENT_SECRET`, or `GOOGLE_CALENDAR_REFRESH_TOKEN` are missing, falls back to `mock_sandbox_adapter` (`syncStatus: "mock_synced"`, `externalEventId: "gcal_mock_..."`).
- Maps `401`/`invalid_grant` -> `"auth_expired"`, `409` -> `"conflict"`, delete -> `"cancelled_synced"`.

### How to Modify or Extend the API
- **Sanitize `calendarConfig`:** Return only `{ "mode", "hasLiveConfig", "calendarId" }` in `list_appointments` (never return `clientSecret` or `refreshToken`).
- **Customize slot hours:** Edit the hourly slot list in `backend/app/modules/appointments/router.py` (currently `09:00`–`18:00`, skipping `13:00–14:00`).

---

## C. Frontend Page Documentation

| Page / Component | Exact File Location | Purpose & Key UI Elements | Backend APIs Used |
| :--- | :--- | :--- | :--- |
| **Service Appointment Booking** | `frontend/src/pages/booking.astro` | Interactive garage selector, date picker, live hourly slot grid, bay & mechanic selectors, vehicle selector, booking confirmation, and PayStation deposit link (`/payments?purpose=appointment_deposit...`). | `GET /api/garages`, `GET /api/vehicles`, `GET /api/appointments/slots`, `POST /api/appointments` |
| **Customer Dashboard (Appointments)** | `frontend/src/pages/customer-dashboard.astro` | Displays upcoming/past appointments with calendar sync status and "Cancel" action. | `GET /api/appointments`, `PATCH /api/appointments/{id}` (`action: "cancel"`) |
| **Workshop Portal (Calendar Schedule Tab)** | `frontend/src/pages/workshop-portal.astro` | Shows garage appointment schedule with "Resync Google Calendar" and "Cancel" controls. | `GET /api/appointments`, `PATCH /api/appointments/{id}` (`action: "resync" | "cancel"`) |
| **Garage Dashboard (Legacy Bookings)** | `frontend/src/pages/garage-dashboard.astro` | Manages legacy `/api/bookings` (separate from `/api/appointments`). | `GET /api/bookings`, `PATCH /api/bookings/{id}` |

---

## D. Backend-Frontend Connection

```text
Frontend Page (booking.astro, customer-dashboard.astro, workshop-portal.astro)
    │
    ▼
Alpine.js Controller + window.msApi (frontend/public/js/api.js)
    │  1. GET /api/appointments/slots?garageId=...&date=...
    │  2. POST /api/appointments  /  PATCH /api/appointments/{id} (modify | resync | cancel)
    ▼
FastAPI Appointments Router (backend/app/modules/appointments/router.py)
    │  - Lazy seeds default serviceBays & mechanics (ensure_garage_resources)
    │  - Enforces bay & mechanic overlap check (409 Conflict)
    │  - Auto-creates repairOrders + vehicleJobCards on confirmation
    ▼
External Services & Database
    │  - Google Calendar API v3 (backend/app/integrations/google_calendar.py) [or mock_sandbox_adapter]
    │  - Notifications Engine (dispatch_notification -> BulkBDSMS / Resend / In-App)
    │  - MongoDB Atlas (appointments, calendarEvents, serviceBays, mechanics, repairOrders, vehicleJobCards, auditLogs)
    ▼
JSON Response ({ item, repairOrder, syncResult })
    │
    ▼
Frontend UI Update (Booking confirmation + PayStation deposit link, or updated Workshop Calendar Schedule)
```
