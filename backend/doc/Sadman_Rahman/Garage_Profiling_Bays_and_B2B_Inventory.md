# Garage Profiling, Bays & B2B Inventory

## A. Feature Information

- **Feature Name:** Garage Profiling, Bays & B2B Inventory
- **Responsible Member:** Sadman Rahman
- **Brief Description:** Covers workshop profile creation and discovery, service bay and mechanic resource modeling, legacy booking & Driver-Proof 4-digit SMS quotation approvals, community workshop services (SOS, wash subscriptions, 30-day warranty complaints), and the B2B wholesale spare-parts catalog and purchase-order inventory workflow (with atomic stock decrement, job-card parts syncing, and trade-credit integration).
- **Current Implementation Status:** **Partially Implemented**
  - **Implemented:** Garage listing & creation (`GET/POST /api/garages`), geolocation locator (`GET /api/garages/locator`), legacy bookings & Driver-Proof SMS quotations (`GET/POST /api/bookings`, `PATCH /api/bookings/{id}`, `POST/PATCH /api/quotations`), SOS/subscriptions/complaints, and full B2B wholesale catalog & purchase-order endpoints (`GET/POST/PATCH /api/b2b/catalog`, `GET/POST /api/b2b/orders`, `PATCH /api/b2b/orders/{id}`).
  - **Not Implemented / Missing:**
    1. **No CRUD API endpoints exist for `serviceBays` or `mechanics` collections.** Both collections have indexes (`backend/app/core/database.py:119–120`) and are only lazily auto-seeded with 3 default bays (`BAY-1..3`) and 2 default mechanics inside `ensure_garage_resources()` (`backend/app/modules/appointments/router.py:38–64`).
    2. **No `PATCH` or `DELETE` endpoint exists for `/api/garages` or `/api/garages/{id}`** (garage profiles cannot be edited or deleted via API).
    3. **`frontend/src/pages/staff.astro`** is a static dealer showroom placeholder page with zero backend API calls and no link to `serviceBays` or `mechanics`.
  - *Known UI/Backend Field Mismatches:*
    1. `garage-dashboard.astro` checks `b.quotation?.approvedByCustomer` and `b.quotation?.approvedVia`, whereas `garages/router.py` stores `quotation.approved` and `quotation.approvedBy`.
    2. `b2b-parts.astro` and `admin-hub.astro` display `po.grandTotalBdt` (and calculate a ৳150 delivery fee client-side for orders < ৳5,000), whereas `workshop/router.py` stores `totalAmount` (subtotal only).
    3. `customer-dashboard.astro` and `admin-hub.astro` read `claimRef`, whereas `garages/router.py` stores `complaintRef`.

---

## B. Backend API Documentation

### A. Garages, Bookings, Quotations & Services (`backend/app/modules/garages/router.py`)

#### 1. List / Get Garage Profiles
- **API / Function Name:** `list_garages`
- **HTTP Method / Route:** `GET /api/garages` (`backend/app/modules/garages/router.py`, lines 57–83)
- **Purpose:** Fetches a single garage by `id` (`{ "item": ... }`) or lists up to 100 garages sorted by `rating` desc (`{ "items": [...] }`).
- **Query Params:** `id` (`str | None`), `city` (`str | None`, regex), `mine` (`"true"` — requires role `garage` or `admin`).
- **Database Collections:** `garages`
- **Auth & Authorization:** `Depends(get_optional_user)`.

#### 2. Create Garage Profile
- **API / Function Name:** `create_garage`
- **HTTP Method / Route:** `POST /api/garages` (`201 Created`, lines 86–127)
- **Purpose:** Creates a new garage profile (`verified: true` only for `admin`; defaults `rating: 4.5` and coordinates from `BD_CITY_COORDS`).
- **Request Body (JSON):** `name` (req), `city` (default `"Dhaka"`), `address`, `location: { lat, lng, area }`, `phone`, `services: list`.
- **Response (`201`):** `{ "item": { ... } }`
- **Database Collections:** `garages`, `auditLogs` (`garage.create`)
- **Auth & Authorization:** `Depends(require_roles(["garage", "admin"]))`.

#### 3. Garage Locator (Shared with Luban Latif)
- `GET /api/garages/locator` — `garage_locator` (lines 130–209, public): Returns nearby garages with Haversine distance, `openSlotsToday` (derived from `serviceBays` & `appointments`), and Google Maps directions URLs.

#### 4. Legacy Bookings & Driver-Proof SMS Quotations
- `GET /api/bookings` — `list_bookings` (lines 212–224, `require_roles(["buyer", "seller", "garage", "admin"])`): Lists up to 100 bookings scoped to accessible garages or own `buyerId`.
- `POST /api/bookings` — `create_booking` (lines 227–267, `201 Created`): Body `{ garageId (req), phone, vehicleId, vehicleInfo, serviceName, price, slot, notes }`. Inserts into `bookings` with `status: "scheduled"`. Logs `booking.create`.
- `PATCH /api/bookings/{id}` — `update_booking` (lines 270–335): Transitions `status` (`scheduled | quoted | approved | in_progress | completed | cancelled`). **Driver-Proof Gate:** blocks `in_progress` if a `quotation` exists with `quotation.approved` falsy. On `completed` with `vehicleId`, inserts a verified record into `serviceRecords`.
- `POST /api/quotations` — `create_quotation` (lines 338–395, `require_roles(["garage", "admin"])` + `assert_garage_access`): Body `{ bookingId (req), amount (100–5,000,000), notes }`. Generates a hashed 4-digit approval code, sends SMS via `send_sms()` (`app/integrations/bulksmsbd.py`), sets booking `status: "quoted"`, returns `{ ok, status, smsStatus, demoApprovalCode? }`.
- `PATCH /api/quotations` — `approve_quotation` (lines 398–445): Body `{ bookingId, action: "approve" | "verify_code", code? }`. Approves directly (owner/admin) or verifies 4-digit SMS code (garage/admin), setting `quotation.approved: true` and `status: "approved"`.
- **Database Collections:** `bookings`, `garages`, `users`, `serviceRecords`, `auditLogs`

#### 5. Related Garage Community Endpoints (`garages/router.py`)
- `GET / POST / PATCH /api/sos` (lines 448–547, `require_auth`): Roadside assistance dispatches (`sosDispatches`, BulkBDSMS).
- `GET / POST / PATCH /api/subscriptions` (lines 550–625, `get_optional_user` / `require_auth`): Car-wash subscription plans (`subscriptions`).
- `GET / POST / PATCH /api/complaints` (lines 628–751, `require_auth` / `admin` on PATCH): 30-day warranty complaints on paid invoices (`complaints`, `invoices`), triggering `recompute_garage_credit()` on `garageCreditAccounts`.

### B. B2B Wholesale Spare-Parts Catalog & Purchase Orders (`backend/app/modules/workshop/router.py`, lines 534–851)

#### 6. List B2B Wholesale Catalog
- **API / Function Name:** `list_b2b_catalog`
- **HTTP Method / Route:** `GET /api/b2b/catalog` (lines 534–565)
- **Purpose:** Lists up to 100 wholesale parts. Strips `costPriceBdt` and hides inactive SKUs for non-admin users.
- **Query Params:** `includeInactive` (`"true"`, admin only), `category`, `model` (regex on `compatibleModels`), `q` (regex on `name`, `sku`, `brand`, `oemPartNo`).
- **Response (`200 OK`):** `{ "items": [ ... ] }`
- **Database Collections:** `wholesaleParts`
- **Auth & Authorization:** `Depends(require_roles(["garage", "mechanic", "admin"]))`.

#### 7. Create & Update B2B Wholesale SKU
- `POST /api/b2b/catalog` — `create_b2b_part` (lines 568–602, `201 Created`, `require_roles(["admin"])`): Body `{ sku (req, unique -> 409), name (req), category, brand, oemPartNo, compatibleModels, costPriceBdt, wholesalePriceBdt, stockQty, supplierName, active }`. Logs `b2b.part_create`.
- `PATCH /api/b2b/catalog` — `update_b2b_part` (lines 605–630, `require_roles(["admin"])`): Body `{ id (req), name?, category?, brand?, costPriceBdt?, wholesalePriceBdt?, stockQty?, active? }`.
- **Database Collections:** `wholesaleParts`, `auditLogs`

#### 8. List B2B Purchase Orders
- **API / Function Name:** `list_b2b_orders`
- **HTTP Method / Route:** `GET /api/b2b/orders` (lines 633–656)
- **Query Params:** `garageId`, `status`, `paymentStatus`.
- **Response (`200 OK`):** `{ "items": [ ... ] }` (limit 100; scoped to accessible garages unless `admin`).
- **Database Collections:** `partsPurchaseOrders`
- **Auth & Authorization:** `Depends(require_roles(["garage", "mechanic", "admin"]))`.

#### 9. Create B2B Purchase Order
- **API / Function Name:** `create_b2b_order`
- **HTTP Method / Route:** `POST /api/b2b/orders` (`201 Created`, lines 659–762)
- **Purpose:** Atomically decrements `wholesaleParts.stockQty` (rolling back on error). If `paymentMode == "trade_credit"`, recomputes credit via `recompute_garage_credit()`, atomically draws down `garageCreditAccounts`, and inserts a `"drawdown"` entry in `creditLedgerEntries`.
- **Request Body (JSON):** `{ "garageId"?: "<oid>", "items": [{ "sku"|"partId": "...", "qty"|"quantity": 2 }], "paymentMode": "trade_credit|paystation|cod", "repairOrderId"?: "<oid>", "notes"?: "..." }`
- **Response (`201`):** `{ "item": { ... } }`
- **Database Collections:** `garages`, `wholesaleParts`, `garageCreditAccounts`, `partsPurchaseOrders`, `creditLedgerEntries`, `auditLogs`
- **Auth & Authorization:** `Depends(require_roles(["garage", "mechanic", "admin"]))` + `assert_garage_access`.

#### 10. Advance / Cancel B2B Purchase Order
- **API / Function Name:** `update_b2b_order`
- **HTTP Method / Route:** `PATCH /api/b2b/orders/{id}` (lines 765–851)
- **Purpose:** Transitions PO `status` (`confirmed | dispatched | delivered | cancelled`). Garages may only cancel `pending` POs; admins can transition freely. On `cancelled`, restores `wholesaleParts.stockQty` and reverses unpaid trade credit (`"reversal"` in `creditLedgerEntries`). On `delivered` with `repairOrderId`, auto-syncs ordered parts into `partsUsage` and sets `syncedToJobCard: true`.
- **Response (`200 OK`):** `{ "item": { ... }, "syncedPartsCount": 2 }`
- **Database Collections:** `partsPurchaseOrders`, `wholesaleParts`, `garageCreditAccounts`, `creditLedgerEntries`, `partsUsage`, `auditLogs`
- **Auth & Authorization:** `Depends(require_roles(["garage", "admin"]))`.

### How to Modify or Extend the API
- **Implement Service Bays & Mechanics CRUD:** Add `GET/POST/PATCH/DELETE /api/garages/{id}/bays` and `/api/garages/{id}/mechanics` in `garages/router.py` operating on `serviceBays` and `mechanics` (already indexed in `database.py`), protected by `require_roles(["garage", "admin"])` + `assert_garage_access`.
- **Add Garage Profile Update:** Add `PATCH /api/garages/{id}` to allow owners/admins to update services, phone, address, and location.
- **Important Considerations:** `serviceBays` and `mechanics` are consumed by `appointments/router.py` (`ensure_garage_resources` and slot conflict checks) and `core/security.py` (`assert_garage_access`). Keep `garageId` stored as a string and preserve `active` boolean semantics.

---

## C. Frontend Page Documentation

| Page / Component | Exact File Location | Purpose & Key UI Elements | Backend APIs Used |
| :--- | :--- | :--- | :--- |
| **Public Garage Profile** | `frontend/src/pages/garage.astro` | Renders workshop verification badge, address, phone, service packages, and links to `/booking?garageId=...` and `/finance-apply?type=garage_finance`. | `GET /api/garages?id=...` |
| **Garage Dashboard (Legacy Bookings)** | `frontend/src/pages/garage-dashboard.astro` | Displays incoming bookings, Driver-Proof 4-digit SMS quotation creation & code verification, and booking status progression. | `GET /api/bookings`, `POST /api/quotations`, `PATCH /api/quotations`, `PATCH /api/bookings/{id}` |
| **B2B Wholesale Parts & Trade Credit** | `frontend/src/pages/b2b-parts.astro` | 3-tab wholesale ordering workspace: Credit Score header bar, searchable Catalog + Cart, Purchase Orders tracker (with cancel & PayStation repayment), and Credit Ledger. | `GET /api/b2b/catalog`, `GET /api/b2b/orders`, `GET /api/b2b/credit`, `POST /api/b2b/orders`, `POST /api/b2b/credit/repay`, `PATCH /api/b2b/orders/{id}` |
| **Workshop Portal (Inline B2B Drawer)** | `frontend/src/pages/workshop-portal.astro` | Allows ordering wholesale parts directly from an open Repair Order (`repairOrderId`) and displays the garage's trade credit bar. | `GET /api/b2b/credit`, `GET /api/b2b/catalog`, `POST /api/b2b/orders` |
| **Admin Hub (B2B Supply Tab)** | `frontend/src/pages/admin-hub.astro` | Admin fulfillment controls for B2B POs (`confirmed`, `dispatched`, `delivered`), credit KYC/limit overrides, overdue scanner, and warranty complaints. | `GET /api/b2b/orders`, `PATCH /api/b2b/orders/{id}`, `GET/POST /api/b2b/credit`, `POST /api/b2b/credit/overdue-check`, `GET/PATCH /api/complaints` |
| **Staff Page (Static Placeholder)** | `frontend/src/pages/staff.astro` | Static dealer showroom placeholder ("Showroom Manager", "Sales Advisor"). **Makes no API calls.** | *None (Not implemented)* |

---

## D. Backend-Frontend Connection

```text
Frontend Page (garage.astro, garage-dashboard.astro, b2b-parts.astro, workshop-portal.astro, admin-hub.astro)
    │
    ▼
Alpine.js Controller + window.msApi (frontend/public/js/api.js)
    │  GET/POST /api/garages, /api/bookings, /api/quotations, /api/b2b/catalog, /api/b2b/orders
    ▼
FastAPI Routers (backend/app/modules/garages/router.py & workshop/router.py)
    │  Dependencies: require_roles(...) + assert_garage_access()
    ▼
Business Logic
    │  - Driver-Proof 4-digit SMS quotation hash & approval gate
    │  - Atomic wholesaleParts stock decrement & rollback on cancel
    │  - Trade-credit drawdown & auto-sync of delivered PO items to repair order partsUsage
    ▼
MongoDB Atlas (garages, serviceBays, mechanics, bookings, wholesaleParts, partsPurchaseOrders, garageCreditAccounts, creditLedgerEntries, partsUsage, auditLogs)
    │  + External: BulkBDSMS (quotation SMS), Google Maps (locator)
    ▼
JSON Response ({ item / items, syncedPartsCount, smsStatus })
    │
    ▼
Frontend UI Update (Garage profile cards, booking quotation status, B2B cart/PO tables, and job-card parts list)
```
