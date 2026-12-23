# 9-Stage Garage Workshop Management & Invoicing Portal

## A. Feature Information

- **Feature Name:** 9-Stage Garage Workshop Management & Invoicing Portal
- **Responsible Member:** Tasnima Bintey Khaled
- **Brief Description:** Full workshop operations portal managing repair orders (`RO-YYYYMMDD-XXXX`) across a 9-stage lifecycle (`Pending` -> `Checked In` -> `Diagnostics` -> `Waiting Approval` -> `In Repair` -> `Parts Ordered` -> `Quality Check` -> `Ready for Pickup` -> `Delivered`), paired with digital Vehicle Job Cards, mechanic/bay assignment, labor and parts tracking, customer-hidden internal notes, service recommendations, manager QC sign-off, automated status notifications, idempotent itemized VAT invoicing (`INV-YYYYMMDD-XXXX`), automatic verified Digital Passport service-record syncing, and PayStation invoice settlement.
- **Current Implementation Status:** **Partially Implemented** — All 6 backend endpoints, 9-stage transitions, job cards, labor/parts logs, idempotent invoicing, passport verification syncing, and PayStation settlement are **fully implemented**, **but frontend templates have enum and field-name mismatches**:
  1. **Quick-Action Stage Buttons (`workshop-portal.astro:97–100, 396`):** Quick buttons send `'Vehicle Received'`, `'In Progress'`, and `'Completed'`, and `statusForm` initializes to `'Accepted'`, all of which fail HTTP `400` because backend `REPAIR_ORDER_STAGES` only accepts the 9 canonical names (`Pending`, `Checked In`, `Diagnostics`, `Waiting Approval`, `In Repair`, `Parts Ordered`, `Quality Check`, `Ready for Pickup`, `Delivered`). Only the "Advanced Status (All 9 Stages)" dropdown and `4. Deliver` (`'Delivered'`) match backend validation.
  2. **Job Card Payload (`workshop-portal.astro:142–162`):** UI sends `{ diagnosisSummary, workPerformed, odometerKm, qualityCheckPassed }`, while backend `update_job_card` reads `{ diagnosticNotes, odometerIn, fuelLevel, intakeChecklist }`.
  3. **Recommendations Key (`workshop-portal.astro:222`, `customer-dashboard.astro:89`):** UI reads `order.serviceRecommendations`; backend stores `order.recommendations`.
  4. **Parts Quantity Key (`workshop-portal.astro:197`):** UI displays `p.quantity`; backend stores `qty`.
  5. **Invoice Payment Status Key (`workshop-portal.astro:292`, `customer-dashboard.astro:113–115`):** UI checks `inv.status === 'paid'`; backend stores `paymentStatus: "unpaid" | "paid"`.

---

## B. Backend API Documentation

All workshop order and invoicing endpoints live in `backend/app/modules/workshop/router.py` (lines 1–535).

- **Canonical 9 Stages (`REPAIR_ORDER_STAGES`):** `["Pending", "Checked In", "Diagnostics", "Waiting Approval", "In Repair", "Parts Ordered", "Quality Check", "Ready for Pickup", "Delivered"]`.

### 1. List Repair Orders
- **API / Function Name:** `list_repair_orders`
- **HTTP Method / Route:** `GET /api/workshop/orders` (`backend/app/modules/workshop/router.py`, lines 42–94)
- **Query Params:** `page` (default `1`), `limit` (default `20`), `garageId?`, `status?`.
- **Response (`200 OK`):** `{ "stages": REPAIR_ORDER_STAGES, "items": [...], "pagination": { "page", "limit", "total", "pages" } }` (strips `internalNotes` for customers via `sanitize_order_for_customer()`).
- **Collections:** `repairOrders`, `garages`. **Auth:** `Depends(require_auth)` (scoped by role: `admin` all, `garage`/`mechanic` accessible garages, customer own `customerId`).

### 2. Create Repair Order
- **API / Function Name:** `create_repair_order`
- **HTTP Method / Route:** `POST /api/workshop/orders` (`201 Created`, lines 97–168)
- **Request Body (JSON):** `{ "garageId"?, "appointmentId"?, "customerId"?, "customerName"?, "customerPhone"?, "customerEmail"?, "vehicleId"?, "vehicleInfo"?, "serviceName"?, "bayId"?, "bayName"?, "assignedMechanicId"?, "assignedMechanicName"?, "estimatedTotal"?, "notes"? }`
- **Logic:** Creates `RO-YYYYMMDD-XXXX` in `"Pending"` stage and auto-creates a linked `vehicleJobCards` document.
- **Collections:** `garages`, `repairOrders`, `vehicleJobCards`, `auditLogs` (`workshop.order_create`).
- **Auth & Authorization:** `Depends(require_roles(["garage", "admin"]))` + `assert_garage_access`.

### 3. Get Repair Order Details
- **API / Function Name:** `get_repair_order`
- **HTTP Method / Route:** `GET /api/workshop/orders/{id}` (lines 171–203)
- **Response (`200 OK`):** `{ "order", "jobCard", "laborRecords", "partsUsage", "invoice", "stages" }` (`internalNotes` stripped for customers).
- **Collections:** `repairOrders`, `vehicleJobCards`, `laborRecords`, `partsUsage`, `invoices`.
- **Auth & Authorization:** `Depends(require_auth)` (`assert_garage_access` or `customerId == user["id"]`).

### 4. Action-Dispatched Repair Order Mutation
- **API / Function Name:** `update_repair_order`
- **HTTP Method / Route:** `PATCH /api/workshop/orders/{id}` (lines 206–378)
- **Auth & Authorization:** `Depends(require_roles(["garage", "mechanic", "admin"]))` + `assert_garage_access`.
- **Request Body (`action`):**
  - `"assign"` (`garage`/`admin` only): `{ assignedMechanicId|mechanicId, assignedMechanicName|mechanicName, bayId?, bayName? }`.
  - `"update_status"`: `{ status (in REPAIR_ORDER_STAGES), note? }` -> appends `statusHistory` and dispatches `repair_order.status_changed` notification (BulkBDSMS + Resend + In-App).
  - `"update_job_card"`: `{ diagnosticNotes?, odometerIn?, fuelLevel?, intakeChecklist? }` (upserts `vehicleJobCards`).
  - `"add_labor"`: `{ description|task, hours (0.1–200), hourlyRate (0–50,000), mechanicName? }` -> inserts `laborRecords` (`totalCost = round(hours * rate)`).
  - `"add_part"`: `{ partName|name, qty|quantity (1–500), unitCost|unitPrice, sku? }` -> inserts `partsUsage` (`totalCost = round(qty * unitCost)`).
  - `"add_internal_note"`: `{ note|text }` -> pushes to `repairOrders.internalNotes` (hidden from customers).
  - `"add_recommendation"`: `{ recommendation|text, priority?, estimatedCost? }` -> pushes to `repairOrders.recommendations`.
  - `"manager_review"` (`garage`/`admin` only): `{ note? }` -> sets `managerReviewed: true`, `managerReviewedBy`, `managerReviewNote`, `managerReviewedAt`.
- **Response (`200 OK`):** `{ "order", "jobCard", "laborRecords", "partsUsage" }`.
- **Collections:** `repairOrders`, `vehicleJobCards`, `laborRecords`, `partsUsage`, `auditLogs`, `notifications`.

### 5. List Workshop Invoices
- **API / Function Name:** `list_invoices`
- **HTTP Method / Route:** `GET /api/workshop/invoices` (lines 381–419, `require_auth`): Paginated list (`items`, `pagination`) scoped to `admin` (all), `garage`/`mechanic` (accessible garages), or customer (`customerId`). Collections: `invoices`.

### 6. Generate Idempotent Itemized Invoice & Sync Digital Passport
- **API / Function Name:** `create_invoice`
- **HTTP Method / Route:** `POST /api/workshop/invoices` (`201 Created`, lines 422–532, `require_roles(["garage", "admin"])` + `assert_garage_access`)
- **Request Body (JSON):** `{ "repairOrderId" (req), "baseServiceFee"?, "vatPct"? (default 5, clamped 0–25), "serviceSummary"? }`
- **Logic:** Idempotent (returns existing invoice with `alreadyGenerated: true` if one already exists for `repairOrderId`). Aggregates `laborRecords` + `partsUsage` + `baseServiceFee` + VAT into `INV-YYYYMMDD-XXXX`, links to `repairOrders`, and automatically inserts a `provenanceStatus: "verified"` record into `serviceRecords` (Vehicle Digital Passport) whenever `order.vehicleId` is set.
- **PayStation Settlement Hook (`payments/router.py:64–78`):** When paid via PayStation (`purpose: "service_invoice"`), marks `invoices.paymentStatus = "paid"`, `repairOrders.paymentStatus = "paid"`, and calls `recompute_garage_credit(db, garageId)`.
- **Collections:** `repairOrders`, `laborRecords`, `partsUsage`, `invoices`, `serviceRecords`, `auditLogs` (`workshop.invoice_create`).

### How to Modify or Extend the API
- **Align quick-action buttons:** Update `workshop-portal.astro` quick buttons to send `'Checked In'`, `'In Repair'`, and `'Ready for Pickup'`, and align job-card/invoice field bindings (`diagnosticNotes`, `odometerIn`, `recommendations`, `qty`, `paymentStatus`).
- **Important Considerations:** Always preserve `sanitize_order_for_customer()` so internal workshop notes are never leaked to vehicle owners.

---

## C. Frontend Page Documentation

| Page / Component | Exact File Location | Purpose & Key UI Elements | Backend APIs Used |
| :--- | :--- | :--- | :--- |
| **9-Stage Workshop Portal** | `frontend/src/pages/workshop-portal.astro` | 3-tab garage console: (1) Repair Orders & Job Cards (9-stage progression, job card editor, labor/parts loggers, internal notes, recommendations, manager QC review, invoice generator), (2) Calendar Schedule, (3) Generated Invoices; plus persistent B2B credit bar and inline wholesale parts drawer. | `GET/POST /api/workshop/orders`, `GET/PATCH /api/workshop/orders/{id}`, `GET/POST /api/workshop/invoices`, `GET/PATCH /api/appointments`, `GET /api/b2b/credit`, `GET /api/b2b/catalog`, `POST /api/b2b/orders` |
| **Customer Dashboard (Active Repairs & Invoices)** | `frontend/src/pages/customer-dashboard.astro` | Tab 2 displays 9-stage repair progress pill bar, assigned mechanic, service recommendations, itemized invoices with "Pay via PayStation" link (`/payments?purpose=service_invoice...`), and "Claim 30-Day Service Warranty" button. | `GET /api/workshop/orders`, `GET /api/workshop/invoices`, `POST /api/complaints` |

---

## D. Backend-Frontend Connection

```text
Frontend Page (workshop-portal.astro, customer-dashboard.astro)
    │
    ▼
Alpine.js Controller + window.msApi (frontend/public/js/api.js)
    │  GET/POST /api/workshop/orders  |  GET/PATCH /api/workshop/orders/{id}  |  GET/POST /api/workshop/invoices
    ▼
FastAPI Workshop Router (backend/app/modules/workshop/router.py)
    │  - assert_garage_access() & sanitize_order_for_customer()
    │  - 9-stage transition validation + idempotent VAT invoice builder
    ▼
MongoDB Atlas & Downstream Services
    │  - Collections: repairOrders, vehicleJobCards, laborRecords, partsUsage, invoices, serviceRecords, auditLogs
    │  - dispatch_notification(event_key="repair_order.status_changed")
    │  - PayStation settlement (purpose="service_invoice") -> marks paid & recomputes B2B credit
    ▼
JSON Response ({ order, jobCard, laborRecords, partsUsage } / { item, alreadyGenerated })
    │
    ▼
Frontend UI Update (Workshop job card, 9-stage status tracker, itemized invoice & PayStation checkout link)
```
