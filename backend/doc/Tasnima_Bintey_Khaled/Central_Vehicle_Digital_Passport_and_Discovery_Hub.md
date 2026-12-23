# Central Vehicle, Digital Passport & Discovery Hub

## A. Feature Information

- **Feature Name:** Central Vehicle, Digital Passport & Discovery Hub
- **Responsible Member:** Tasnima Bintey Khaled
- **Brief Description:** Serves as the central vehicle registry and Digital Passport for MotoSheba, storing BRTA document expiries (Tax Token, Fitness, Insurance), provenance-tagged service history (`verified` workshop records vs `owner_reported`), PII-redacted public passport sharing (`?public=ID`), Dhaka-traffic-adjusted predictive maintenance health scoring with odometer OCR, customer garage dashboard, roadside SOS dispatch, and the main platform Discovery Hub landing page.
- **Current Implementation Status:** **Partially Implemented** — Vehicle registration/passport CRUD, PII-redacted public passport sharing, customer dashboard, Discovery Hub (`index.astro`), and backend predictive health + odometer OCR are **fully working**, **but there are frontend field-name mismatches on `health-dashboard.astro` and `sos-dispatch.astro`**:
  1. **`health-dashboard.astro` vs `vehicles/predictive.py`:** UI reads `health.spec.intervalsKm.engineOil`, `health.spec.intervalsKm.brakePads`, `health.spec.oilCapacityL`, `health.formula`, `health.baseline`, task keys `t.dueAtKm`/`t.dueDate`/`t.status === 'good'`, and consumable keys `p.id`/`p.urgent`/`p.fitReason`/`p.price`. Backend returns flat `oilIntervalKm`/`brakePadsKm`, top-level `baseline` (not inside `health`), task keys `estimatedDueDate`/`remainingKm`/`drivenSinceKm`/`adjustedIntervalKm`/`daysRemaining`/`status: "healthy"|"due_soon"|"overdue"`, and consumable keys `sku`/`name`/`category`/`priceBdt`/`priority`.
  2. **`sos-dispatch.astro` vs `garages/router.py`:** UI reads `active.customerCoords`, `active.assignedUnit`, `active.technicianName`, `active.technicianPhone`, whereas `POST /api/sos` stores `coords` and does not populate `assignedUnit`/`technicianName`/`technicianPhone`.

---

## B. Backend API Documentation

Vehicle and predictive health endpoints live in `backend/app/modules/vehicles/router.py`, backed by `backend/app/modules/vehicles/predictive.py` and `backend/app/integrations/google_vision.py`.

### 1. List / Get Vehicles
- **API / Function Name:** `get_vehicles`
- **HTTP Method / Route:** `GET /api/vehicles` (`backend/app/modules/vehicles/router.py`, lines 20–67)
- **Query Params:** `id` (`str | None`), `all` (`"true"` — honored for `admin`/`garage`; projects out `ownerName` for `garage`).
- **Response (`200 OK`):** With `id`: `{ "vehicle", "serviceRecords", "inspections" }`. Without `id`: `{ "items": [...] }`.
- **Database Collections:** `vehicles`, `serviceRecords`, `vehicleInspections`
- **Auth & Authorization:** `Depends(require_auth)` (single vehicle lookup allows owner, `admin`, `garage`, or any user if `publicPassportEnabled == true`).

### 2. Register Vehicle
- **API / Function Name:** `create_vehicle`
- **HTTP Method / Route:** `POST /api/vehicles` (`201 Created`, lines 70–125)
- **Request Body (JSON):** `{ "make" (req), "model" (req), "registrationNumber" (req, uppercased, unique -> 409), "chassisNo", "year" (1980–2030), "mileageKm" (0–2M), "brtaExpiries": { "taxTokenExpiry", "fitnessExpiry", "insuranceExpiry" }, "publicPassportEnabled": true }`
- **Response (`201 Created`):** `{ "vehicle": { ... } }`
- **Database Collections:** `vehicles`, `auditLogs` (`vehicle.register`). **Auth:** `Depends(require_auth)`.

### 3. Update Vehicle & Log Owner-Reported Service
- **API / Function Name:** `update_vehicle`
- **HTTP Method / Route:** `PATCH /api/vehicles` (lines 128–199)
- **Request Body (JSON):** `{ "vehicleId"|"id", "publicPassportEnabled"?, "mileageKm"?, "brtaExpiries"?, "addDocument"?: { "type", "url" }, "addOwnerRecord"?: { "garageName", "workCompleted", "partsUsed", "invoiceTotal", "serviceDate" } }`
- **Response (`200 OK`):** `{ "ok": true, "vehicle": { ... } }` (`addOwnerRecord` inserts into `serviceRecords` with `provenanceStatus: "owner_reported"`).
- **Database Collections:** `vehicles`, `serviceRecords`, `auditLogs` (`vehicle.update`). **Auth:** `Depends(require_auth)` (owner or `admin`).

### 4. Public PII-Redacted Digital Passport
- **API / Function Name:** `get_public_passport`
- **HTTP Method / Route:** `GET /api/vehicles/public-passport` (lines 202–264)
- **Query Params:** `id` (`str`, required — matches ObjectId, `registrationNumber`, or `chassisNo`).
- **Response (`200 OK`):** `{ "publicMode": true, "privacyNotice": "...", "vehicle" (ownerId/ownerName/documents stripped), "serviceRecords" (only provenanceStatus=="verified"), "inspections", "digitalInspections" (status=="submitted", responses omitted) }`. Returns `403` if `publicPassportEnabled` is false.
- **Database Collections:** `vehicles`, `serviceRecords`, `vehicleInspections`, `digitalInspections`. **Auth:** Public.

### 5. Predictive Maintenance Health Dashboard
- `GET /api/health/dashboard` — `get_health_dashboard` (lines 267–298, `require_auth`): Query `vehicleId?`. Computes predictive health via `compute_vehicle_health()` (`predictive.py:113–210`, Dhaka traffic severity factor `0.82` vs `1.0`). Returns `{ "vehicles", "selected", "baseline", "health", "logbook" }`.
- `POST /api/health/dashboard` — `save_health_baseline` (lines 301–354, `require_auth`, owner/`admin`): Upserts `maintenanceBaselines` (`currentKm`, `dailyAvgKm`, `dhakaTraffic`, `lastOilChangeKm`, `lastAirFilterKm`, `lastBrakePadsKm`, `lastBrakeFluidKm`, `lastCoolantKm`, `lastTransmissionKm`, `batteryAgeMonths`), syncs `vehicles.mileageKm`, recomputes health. Logs `health.baseline_update`.
- `POST /api/health/ocr-odometer` — `ocr_odometer` (lines 357–408, `require_auth`, owner/`admin`): Shared with Sadman's OCR Engine. Calls `scan_odometer_image()` (`google_vision.py`), updates mileage & baseline, returns `{ "ok", "provider", "detectedKm", "rawDetectedText", "disclaimer", "health" }`.

### 6. Shared SOS Roadside Dispatch Endpoints (`backend/app/modules/garages/router.py`)
- `GET /api/sos` (lines 449–456), `POST /api/sos` (lines 459–501, triggers BulkBDSMS), `PATCH /api/sos` (lines 504–540) — Collections: `sosDispatches`, `auditLogs`.

### How to Modify or Extend the API
- **Add new vehicle model specs or consumables:** Update `VEHICLE_SPECS` and `CONSUMABLE_CATALOG` in `backend/app/modules/vehicles/predictive.py`.
- **Important Considerations:** Never relax PII stripping (`ownerId`, `ownerName`, `documents`) in `get_public_passport`, and always enforce `provenanceStatus == "verified"` for publicly visible service records.

---

## C. Frontend Page Documentation

| Page / Component | Exact File Location | Purpose & Key UI Elements | Backend APIs Used |
| :--- | :--- | :--- | :--- |
| **Vehicle Digital Passport** | `frontend/src/pages/vehicle-passport.astro` | Dual-mode: Public read-only (`?public=ID`) and Owner mode. Registration form, vehicle selector, public-share toggle, BRTA expiry badges, provenance-tagged service timeline, owner service log form, 150-point inspection PDF links. | `GET /api/vehicles/public-passport`, `GET/POST/PATCH /api/vehicles`, `GET /api/digital-inspections/export-pdf` |
| **Predictive Health Dashboard** | `frontend/src/pages/health-dashboard.astro` | Vehicle selector, print-to-PDF logbook, health score card, manufacturer specs, odometer OCR upload, baseline editor, predictive task queue with Google Calendar deep-links, consumable recommender linking to `/payments`, service logbook. | `GET/POST /api/health/dashboard`, `POST /api/health/ocr-odometer` |
| **Customer Dashboard** | `frontend/src/pages/customer-dashboard.astro` | Unified owner hub (Tab 1: My Garage & Passport, Tab 2: Active Repairs & Invoices, Tab 3: Loans, Insurance & Alerts). | `GET /api/vehicles`, `/api/appointments`, `/api/workshop/orders`, `/api/workshop/invoices`, `/api/notifications`, `/api/complaints` |
| **Discovery Hub Landing Page** | `frontend/src/pages/index.astro` | Hero search bar (redirects to `/listings?search=...`), 4 platform pillar cards, featured 6-vehicle grid. | `GET /api/listings?limit=6` |
| **SOS Roadside Dispatch** | `frontend/src/pages/sos-dispatch.astro` | Browser geolocation SOS dispatch, OpenStreetMap embed, Google Maps route link, dispatch status tracker. | `GET/POST /api/sos` |

---

## D. Backend-Frontend Connection

```text
Frontend Page (vehicle-passport.astro, health-dashboard.astro, customer-dashboard.astro, index.astro, sos-dispatch.astro)
    │
    ▼
Alpine.js Controller + window.msApi (frontend/public/js/api.js)
    │  GET/POST/PATCH /api/vehicles  |  GET /api/vehicles/public-passport  |  GET/POST /api/health/dashboard
    ▼
FastAPI Vehicles Router (backend/app/modules/vehicles/router.py)
    │  - predictive.py: Dhaka-traffic-adjusted maintenance intervals & consumable recommender
    │  - google_vision.py: Odometer OCR (with local_ocr_simulator fallback)
    ▼
MongoDB Atlas (vehicles, serviceRecords, vehicleInspections, digitalInspections, maintenanceBaselines, auditLogs)
    │
    ▼
JSON Response ({ vehicle, serviceRecords, inspections } / { vehicles, selected, baseline, health, logbook })
    │
    ▼
Frontend UI Update (Digital Passport timeline, BRTA expiry badges, predictive health score, and public share card)
```
