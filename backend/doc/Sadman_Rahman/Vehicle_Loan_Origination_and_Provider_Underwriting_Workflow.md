# Vehicle Loan Origination & Provider Underwriting Workflow

## A. Feature Information

- **Feature Name:** Vehicle Loan Origination & Provider Underwriting Workflow
- **Responsible Member:** Sadman Rahman
- **Brief Description:** End-to-end auto loan and vehicle-backed loan origination workflow paired with a bank/insurer underwriting desk. Supports both general finance/insurance applications routed through a simulated provider adapter (`/api/applications`, `/api/provider/queue`) and a structured 7-stage vehicle-backed loan protocol (`/api/vehicle-loans`) featuring encumbrance checklists, attachment validation, independent ownership/BRTA/NID/valuation verification gating approvals, structured lender handoff summaries, and automated status notifications.
- **Current Implementation Status:** **Fully Implemented** (all 10 backend endpoints, simulated provider adapter, ownership-verification approval gate, lender handoff builder, notifications, and 6 connected frontend pages are live).
  - *Known UI/Backend Field Mismatches:*
    1. `vehicle-loans.astro`, `provider-queue.astro`, and `admin-hub.astro` reference `loan.applicationRef`, `loan.submittedVehicleInfo.*`, `loan.verifiedVehicleInfo.*`, and `handoff.requestedFinancing.*` / `handoff.independentVerification.computedLtvOnVerifiedValuationPct`, whereas `finance/router.py` stores flat fields (`referenceCode`, `registrationNumber`, `make`, `model`, `year`, `declaredOwnerName`, `declaredEstimatedValueBdt`, `ownershipVerified`) and `_build_lender_handoff()` returns `applicantSubmitted` and `independentlyVerified`.
    2. `GET /api/provider/queue` is only consumed by `provider-application.astro`; `provider-queue.astro` directly consumes the newer specialized endpoints (`/api/garage-financing`, `/api/vehicle-loans`, `/api/insurance/*`).

---

## B. Backend API Documentation

All endpoints reside in `backend/app/modules/finance/router.py`, backed by `backend/app/integrations/provider_adapter.py`.

### A. Providers, Applications & Simulated Underwriter Queue (`finance/router.py`, lines 366–506)

1. **`list_providers`** — `GET /api/providers` (lines 366–372, public): Query `type` (`lender | insurer`). Returns `{ "items": [...] }` (limit 100) from `providers`.
2. **`list_applications`** — `GET /api/applications` (lines 375–384, `require_auth`): Query `type` (`finance | insurance | claim | garage_finance`). `admin`/`provider` see all; others see own `applicantId`. Collections: `applications`.
3. **`create_application`** — `POST /api/applications` (lines 387–432, `201 Created`, `require_auth`):
   - **Body:** `type` (default `"finance"`), `providerId`, `providerName`, `vehicleTitle`, `chassisNo`, `requestedAmount`, `downPayment`, `termMonths`, `monthlyIncome`, `notes`, `checklist`.
   - **Logic:** Calls `get_provider_adapter(provider_doc).submit_application(doc)` (`backend/app/integrations/provider_adapter.py:1–48`), producing `externalRef: "SIM-<base36>"`, `isSimulated: true`, and `status: "under_review"`.
   - **Collections:** `providers`, `applications`, `auditLogs` (`application.create`).
4. **`update_application_status`** — `PATCH /api/applications/{id}/status` (lines 435–465, `require_roles(["provider", "admin", "buyer", "seller", "garage"])`): Updates `status` (`submitted | under_review | docs_requested | conditionally_approved | declined | active | closed`) and appends `statusHistory`. Collections: `applications`, `auditLogs`.
5. **`provider_queue`** — `GET /api/provider/queue` (lines 468–480, `require_roles(["provider", "admin"])`): Returns `{ "isSimulated": true, "notice": "...", "items": [...] }` from `applications`.
6. **`provider_update_application`** — `PATCH /api/provider/applications/{id}` (lines 483–506, `require_roles(["provider", "admin"])`): Underwriter decision endpoint updating `applications` and writing `auditLogs`.

### B. Vehicle-Backed Loan Origination (`finance/router.py`, lines 756–1019)

- **Lifecycle Enum (`VEHICLE_LOAN_STATUSES`):** `["Draft", "Submitted", "Ownership Verification", "Underwriting", "Approved", "Disbursed", "Rejected"]`.

7. **`list_vehicle_loans`** — `GET /api/vehicle-loans` (lines 786–813, `require_auth`):
   - **Query Params:** `page` (default `1`), `limit` (default `20`), `status`.
   - **Response (`200 OK`):** `{ "statuses": [...], "items": [...], "pagination": { "page", "limit", "total", "pages" } }`. (`admin`/`provider` see all; others see own `ownerId`).
   - **Collections:** `vehicleLoanApplications`.
8. **`create_vehicle_loan`** — `POST /api/vehicle-loans` (lines 816–898, `201 Created`, `require_auth`):
   - **Body:** `vehicleId`, `registrationNumber`, `chassisNo`, `make`, `model`, `year`, `requestedAmount` (`50,000–50,000,000`), `tenureMonths` (`6–84`, default `36`), `loanPurpose`, `declaredOwnerName`, `declaredNidNumber`, `declaredEstimatedValueBdt`, `encumbranceChecklist`, `lenderName`, `phone`, `documents` (validated via `validate_attachment_list`), `saveAsDraft`.
   - **Logic:** Creates `VL-YYYY-XXXXXX` application, initializes linked `vehicleOwnershipVerifications` record (`ownershipVerified: false`), and dispatches `vehicle_loan.status_changed` notification if submitted.
   - **Collections:** `vehicles`, `vehicleLoanApplications`, `vehicleOwnershipVerifications`, `notifications`, `auditLogs`.
9. **`get_vehicle_loan`** — `GET /api/vehicle-loans/{id}` (lines 901–922, `require_auth` — owner, `provider`, or `admin`):
   - **Response (`200 OK`):** `{ "item": {...}, "ownershipVerification": {...}, "lenderHandoffSummary": { "applicantSubmitted": {...}, "independentlyVerified": {...} }, "statuses": [...] }` (built by `_build_lender_handoff()`, lines 756–783).
   - **Collections:** `vehicleLoanApplications`, `vehicleOwnershipVerifications`.
10. **`update_vehicle_loan`** — `PATCH /api/vehicle-loans/{id}` (lines 925–1019, `require_auth`):
    - **Body (`action`):**
      - `"upload_document"`: Validates via `validate_attachment` and pushes to `documents`.
      - `"submit"`: Moves `"Draft"` -> `"Submitted"`.
      - `"verify_ownership"` (`provider`/`admin` only): Updates `vehicleOwnershipVerifications` (`brtaRegistryChecked`, `nidMatched`, `encumbranceVerifiedClear`, `independentValuationBdt`, `valuationSource`, `verifierNotes`) and computes `ownershipVerified = brta_ok and nid_ok and enc_ok` on both collections.
      - `"review_status"` (`provider`/`admin` only): Transitions `status` within `VEHICLE_LOAN_STATUSES`. **Hard Gate:** rejects `"Approved"` or `"Disbursed"` with `400` unless `ownershipVerified` is `true`. Dispatches `vehicle_loan.status_changed`.
    - **Collections:** `vehicleLoanApplications`, `vehicleOwnershipVerifications`, `notifications`, `auditLogs`.

### External Integration (`backend/app/integrations/provider_adapter.py`)
- `SimulatedProviderAdapter` (`is_simulated = True`): Returns simulated `externalRef` (`SIM-<base36>`) and `"under_review"` status without calling an external bank API. Designed as an adapter boundary for future real bank integrations.

### How to Modify or Extend the API
- **Add real bank webhook/API adapter:** Subclass or branch inside `get_provider_adapter()` (`provider_adapter.py`) based on `provider_doc.get("integrationType")`.
- **Add LTV calculation to handoff:** Compute `computedLtvOnVerifiedValuationPct` inside `_build_lender_handoff()` (`finance/router.py:756–783`) when `independentValuationBdt > 0`.
- **Important Considerations:** Never bypass the `ownershipVerified` check in `update_vehicle_loan` (`review_status`) before transitioning to `"Approved"` or `"Disbursed"`.

---

## C. Frontend Page Documentation

| Page / Component | Exact File Location | Purpose & Key UI Elements | Backend APIs Used |
| :--- | :--- | :--- | :--- |
| **Vehicle-Backed Loans Portal** | `frontend/src/pages/vehicle-loans.astro` | 7-stage vehicle loan origination form (draft/submit, encumbrance checklist, document upload), independent ownership verification checklist (provider/admin), lender handoff summary viewer, and status controls. | `GET /api/vehicles`, `GET/POST /api/vehicle-loans`, `GET/PATCH /api/vehicle-loans/{id}` |
| **Finance Application Form** | `frontend/src/pages/finance-apply.astro` | Auto/garage finance application form with lender selector and consent-gated document signing. | `GET /api/providers?type=lender`, `POST /api/documents/sign`, `POST /api/applications` |
| **My Applications Tracker** | `frontend/src/pages/my-applications.astro` | Displays user's general finance/insurance applications, `statusHistory` timeline, and PayStation links. | `GET /api/applications` |
| **Simulated Provider Application Review** | `frontend/src/pages/provider-application.astro` | Individual application underwriter review page (`?id=...`) with approve/decline/request-docs actions. | `GET /api/provider/queue`, `PATCH /api/provider/applications/{id}` |
| **Unified Provider Underwriting Desk** | `frontend/src/pages/provider-queue.astro` | 3-tab bank/insurer workspace covering Garage Financing + B2B Credit, Vehicle Loans, and Insurance Quotes & Claims. | `GET /api/vehicle-loans`, `GET /api/garage-financing`, `GET /api/b2b/credit?all=true`, `GET /api/insurance/quotes`, `GET /api/insurance/claims`, `PATCH /api/garage-financing/{id}` |
| **Admin Hub (Review Queues)** | `frontend/src/pages/admin-hub.astro` | Displays vehicle loan counts and recent applications alongside other admin queues. | `GET /api/vehicle-loans` |

---

## D. Backend-Frontend Connection

```text
Frontend Page (vehicle-loans.astro, finance-apply.astro, my-applications.astro, provider-queue.astro, provider-application.astro)
    │
    ▼
Alpine.js Controller + window.msApi (frontend/public/js/api.js)
    │  POST /api/applications  |  POST /api/vehicle-loans  |  PATCH /api/vehicle-loans/{id} (verify_ownership / review_status)
    ▼
FastAPI Finance Router (backend/app/modules/finance/router.py)
    │  - SimulatedProviderAdapter (backend/app/integrations/provider_adapter.py)
    │  - Independent ownership/BRTA/NID/encumbrance gate before Approved/Disbursed
    │  - _build_lender_handoff() separates applicant-declared vs independently verified data
    ▼
MongoDB Atlas (providers, applications, vehicleLoanApplications, vehicleOwnershipVerifications, vehicles, auditLogs)
    │  + Notifications Engine (dispatch_notification -> vehicle_loan.status_changed)
    ▼
JSON Response ({ item, ownershipVerification, lenderHandoffSummary, statuses })
    │
    ▼
Frontend UI Update (Application status timelines, ownership verification badges, and lender handoff summary cards)
```
