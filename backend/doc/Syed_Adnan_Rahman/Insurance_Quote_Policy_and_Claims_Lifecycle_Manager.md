# Insurance Quote, Policy & Claims Lifecycle Manager

## A. Feature Information

- **Feature Name:** Insurance Quote, Policy & Claims Lifecycle Manager
- **Responsible Member:** Syed Adnan Rahman
- **Brief Description:** Full automotive insurance lifecycle platform covering quick deterministic premium estimation (third-party, comprehensive, zero-depreciation with age loading, CC surcharge, NCB discount, 15% VAT, and stamp duty), insurer comparison, formal quote requests with partner underwriting offers, 1-year policy issuance (`POL-YYYY-XXXXXX`), 30-day renewal reminder scanning with automated notifications, and 7-stage First Notice of Loss (FNOL) claims management (`CLM-YYYY-XXXXXX`) with validated document attachments and certified garage assignment.
- **Current Implementation Status:** **Partially Implemented** — All 12 backend endpoints in `insurance/router.py` are **fully implemented**, **but there are frontend gaps and schema mismatches**:
  1. **`frontend/src/pages/renewals.astro` is Static (Not Connected):** Contains only a 28-line static info card linking to `/insurance-quote` with zero JS/API calls. Actual renewal reminder scanning (`POST /api/insurance/policies`) is implemented inside `insurance-hub.astro`.
  2. **`insurance-quote.astro` vs `POST /api/insurance/quote`:** Backend returns `quote.totalAnnualPremium` and `offers[].estimatedAnnualPremium` (without `breakdown`, `formula`, `deductible`, `cashlessGarages`, `claimSlaDays`), whereas `insurance-quote.astro` reads `res.quote.breakdown.annualTotal`, `res.quote.formula`, `o.annualPremium`, `o.deductible`, `o.cashlessGarages`, `o.claimSlaDays`.
  3. **`insurance-hub.astro` minor schema mismatches:** `DEFAULT_POLICY_CATALOG` uses `name`/`provider`/`highlights` while the UI reads `planName`/`providerName`/`durationMonths`/`coverageDetails`/`exclusions`; accepted quotes set `status: "policy_issued"` while UI checks `q.status !== 'accepted'`; claim status updates store notes in `timeline[].note` and end at `"Settled"` while UI reads `c.reviewerRemarks` and checks `['Approved','Closed']`.
  4. **`claim-prep.astro` vs `POST /api/claims`:** Backend stores `estimatedCost`, while UI renders `c.requestedAmount`.

---

## B. Backend API Documentation

All 12 endpoints live in `backend/app/modules/insurance/router.py`, backed by `calculate_insurance_quote()` (`backend/app/utils/validation.py:70–110`), `file_validation.py`, and `notifications/service.py`.

### 1. Insurer Comparison & Quick Premium Estimator
- `GET /api/insurance/compare` — `compare_insurers` (lines 60–63, public): Lists insurer partners from `providers` (`type: "insurer"`).
- `POST /api/insurance/quote` — `quick_insurance_quote` (lines 66–92, public):
  - **Body:** `vehicleValue`, `vehicleYear` (default `2022`), `coverageType` (`third_party | comprehensive | zero_dep`, default `comprehensive`), `engineCc` (default `1500`), `claimFreeYears` (`0–5`).
  - **Formula (`validation.py:70–110`):** Base rate `0.45%` / `2.1%` / `2.65%`, age loading up to `60%`, CC surcharge (`1200`/`2200`/`4500` BDT), NCB `5%/yr` up to `25%`, `15%` VAT + `500` BDT stamp duty.
  - **Response (`200 OK`):** `{ "quote": { "vehicleValue", "vehicleYear", "coverageType", "engineCc", "ncbDiscountPct", "netPremium", "vat15Pct", "stampDuty", "totalAnnualPremium", "monthlyEquivalent" }, "offers": [{ "providerId", "providerName", "isSimulated", "estimatedAnnualPremium", "coverageType" }] }`.
  - **Collections:** `providers`.

### 2. Formal Quote Requests & Policy Issuance
- `GET /api/insurance/quotes` — `list_insurance_quotes` (lines 95–128, `require_auth`): Paginated list (`admin`/`provider` see all; customers see own `customerId`). Query: `page`, `limit`, `status`. Collections: `insuranceQuotes`.
- `POST /api/insurance/quotes` — `create_insurance_quote_request` (lines 131–193, `201 Created`, `require_auth`): Body `{ vehicleId?, vehicleLabel, registrationNumber, vehicleValue, vehicleYear, coverageType, engineCc, claimFreeYears, phone }`. Creates `INQ-YYYY-XXXXXX` with an auto-generated baseline offer (`QT-XXXXXX`). Collections: `vehicles`, `insuranceQuotes`, `auditLogs` (`insurance.quote_create`).
- `PATCH /api/insurance/quotes` — `update_insurance_quote` (lines 196–291, `require_auth`): Body `id` / `quoteId` + `action`:
  - `"add_quotation"` (`admin`/`provider` only): Pushes partner offer (`providerName`, `coverageType`, `annualPremiumBdt`, `deductibleBdt`, `notes`) into `quotations[]`.
  - `"accept_quotation"` (quote owner or `admin`): Issues a 1-year active policy (`POL-YYYY-XXXXXX`) in `userInsurancePolicies`, sets quote `status: "policy_issued"`, logs `insurance.policy_issue`. Returns `{ "item", "policy" }`.
  - **Collections:** `insuranceQuotes`, `userInsurancePolicies`, `auditLogs`.

### 3. Policies Catalog & 30-Day Renewal Reminder Scanner
- `GET /api/insurance/policies` — `list_insurance_policies` (lines 294–312, `get_optional_user`): Returns `{ "catalog": DEFAULT_POLICY_CATALOG (3 plans), "userPolicies": [...] }` (`all=true` for `admin`/`provider`). Collections: `userInsurancePolicies`.
- `POST /api/insurance/policies` — `scan_insurance_renewals` (lines 315–359, `require_auth`): Body `{ "scanAll"?: bool }` (`admin`/`provider` only). Scans active policies expiring within `0 <= days_left <= 30` and dispatches deduplicated `insurance.renewal_reminder` notifications. Returns `{ "ok": true, "scanned", "notifiedCount", "notified": [{ "policyNumber", "daysLeft" }] }`.

### 4. FNOL Insurance Claims Lifecycle
- **Stages (`CLAIM_STAGES`):** `["Submitted", "Under Review", "Surveyor Assigned", "Documents Requested", "Approved", "Settled", "Rejected"]`.
- `GET /api/insurance/claims` — `list_insurance_claims` (lines 362–396, `require_auth`): Paginated list + `stages` (`admin`/`provider` see all; customers see own). Collections: `insuranceClaims`.
- `POST /api/insurance/claims` — `create_insurance_claim` (lines 399–462, `201 Created`, `require_auth`): Body `{ incidentDescription (req), documents (validated via validate_attachment_list), phone, vehicleId, vehicleLabel, policyNumber, providerName, incidentType, incidentDate, incidentLocation, policeGdNumber, estimatedDamageBdt }`. Creates `CLM-YYYY-XXXXXX` and dispatches `insurance.claim_status_changed`. Collections: `insuranceClaims`, `auditLogs`, `notifications`.
- `PATCH /api/insurance/claims` — `update_insurance_claim` (lines 465–534, `require_auth`): Body `id` / `claimId` + `action`:
  - `"upload_document"` (owner/`admin`/`provider`): Validates via `validate_attachment` and appends to `documents[]`.
  - `"update_status"` (`admin`/`provider` only): Advances `status` within `CLAIM_STAGES`, optionally sets `approvedSettlementBdt`, `assignedGarageId`, `assignedGarageName`, appends `timeline[]`, and dispatches `insurance.claim_status_changed`.

### 5. Legacy Claims Packet Endpoints
- `GET /api/claims` (`list_legacy_claims`, lines 537–546, `require_auth`) & `POST /api/claims` (`create_legacy_claim`, lines 549–579, `201 Created`, `require_auth`): Read/insert legacy claim packets in `applications` (`type: "claim"`).

### How to Modify or Extend the API
- **Wire `renewals.astro`:** Connect `renewals.astro` to `GET /api/insurance/policies` and `POST /api/insurance/policies` (or redirect users to `/insurance-hub`).
- **Align `insurance-quote.astro` & `insurance-hub.astro` fields:** Either add `planName`/`providerName`/`breakdown` aliases in `insurance/router.py` or update the Alpine bindings in the Astro pages.

---

## C. Frontend Page Documentation

| Page / Component | Exact File Location | Purpose & Key UI Elements | Backend APIs Used |
| :--- | :--- | :--- | :--- |
| **Insurance Hub** | `frontend/src/pages/insurance-hub.astro` | 3-tab lifecycle manager: (1) Policies & 30-Day Renewal Scanner, (2) Quote Requests & Partner Offers / Policy Issuance, (3) FNOL Claims Filing, Document Upload & Certified Garage Assignment. | `GET/POST /api/insurance/policies`, `GET/POST/PATCH /api/insurance/quotes`, `GET/POST/PATCH /api/insurance/claims`, `GET /api/vehicles`, `GET /api/garages` |
| **Quick Insurance Quote** | `frontend/src/pages/insurance-quote.astro` | Standalone premium estimator (`?value=&year=` prefill) and simulated insurer offer submission. | `POST /api/insurance/quote`, `POST /api/applications` (`type: "insurance"`) |
| **Policies & Insurer Compare** | `frontend/src/pages/policies.astro` | Side-by-side insurer comparison and user's submitted insurance applications. | `GET /api/insurance/compare`, `GET /api/applications?type=insurance` |
| **Claim Preparation Checklist** | `frontend/src/pages/claim-prep.astro` | Legacy claim document checklist and packet submission. | `GET /api/claims`, `POST /api/claims` |
| **Renewals Page (Static)** | `frontend/src/pages/renewals.astro` | Static informational card linking to `/insurance-quote`. **Makes no API calls.** | *None (Not implemented)* |
| **Provider Queue (Insurance Tab)** | `frontend/src/pages/provider-queue.astro` | Insurer underwriting desk showing incoming quotes and FNOL claims with links to `/insurance-hub`. | `GET /api/insurance/quotes`, `GET /api/insurance/claims` |
| **Admin Hub (Claims Queue)** | `frontend/src/pages/admin-hub.astro` | Displays total and recent 6 insurance claims with quick link to `/insurance-hub`. | `GET /api/insurance/claims` |

---

## D. Backend-Frontend Connection

```text
Frontend Page (insurance-hub.astro, insurance-quote.astro, policies.astro, claim-prep.astro, provider-queue.astro)
    │
    ▼
Alpine.js Controller + window.msApi (frontend/public/js/api.js)
    │  POST /api/insurance/quote  |  GET/POST/PATCH /api/insurance/quotes, /policies, /claims
    ▼
FastAPI Insurance Router (backend/app/modules/insurance/router.py)
    │  - calculate_insurance_quote() (validation.py)
    │  - validate_attachment_list() (file_validation.py)
    │  - Quote -> Policy issuance (POL-*) & 7-stage FNOL claim workflow (CLM-*)
    ▼
MongoDB Atlas & Notifications Service
    │  - Collections: providers, insuranceQuotes, userInsurancePolicies, insuranceClaims, applications, vehicles, auditLogs
    │  - dispatch_notification() -> insurance.renewal_reminder & insurance.claim_status_changed (BulkBDSMS / Resend / In-App)
    ▼
JSON Response ({ quote, offers } / { item, policy } / { catalog, userPolicies } / { stages, items })
    │
    ▼
Frontend UI Update (Quote comparison cards, active policies & renewal alerts, FNOL claim timelines)
```
