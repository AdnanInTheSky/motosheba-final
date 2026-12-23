# Garage Business Financing & B2B Credit Workflow

## A. Feature Information

- **Feature Name:** Garage Business Financing & B2B Credit Workflow
- **Responsible Member:** Tasnima Bintey Khaled
- **Brief Description:** Combines two financial empowerment engines for partner workshops: (1) **Garage Business Financing** (`equipment_financing` and `working_capital`) with auto-computed platform-verified revenue/order evidence, document upload & verification, 7-stage underwriting (`Draft` -> `Submitted` -> `Under Review` -> `Documents Requested` -> `Approved` -> `Disbursed` / `Rejected`), and notifications; and (2) **B2B Trade Credit Workflow**, featuring a deterministic 0–100 Credit Score & Risk Grade (`A`–`D`) engine (`b2b_credit.py`), tiered credit limits (`locked`, `starter` <= ৳25k/14d, `growth` <= ৳75k/14d, `pro` <= ৳200k/21d), Bank Dossier generation, PayStation trade-credit repayment with ledger restoration, and automated overdue scanning/freezing.
- **Current Implementation Status:** **Partially Implemented** — All 9 backend endpoints (5 garage financing + 4 B2B credit), deterministic credit scoring (`b2b_credit.py`), PayStation repayment initiation/settlement, and overdue notifications are **fully implemented**, **but frontend pages have field-name mismatches**:
  1. **`garage-financing.astro` vs `finance/router.py`:** UI reads `evidence.metrics.*`, `app.applicationRef`, `app.businessInfo.tradeLicenseNo`, `app.invoiceVerificationSummary.*`, `app.platformActivityEvidence.metrics.combinedVerifiedRevenueBdt`, and `app.reviewerRemarks`, whereas backend returns flat `evidence` (`totalRepairOrders`, `paidInvoicesCount`, `verifiedServiceRecordsCount`, `verifiedPlatformRevenueBdt`), `referenceCode`, top-level `tradeLicenseNo`, `platformEvidence.verifiedPlatformRevenueBdt`, and `timeline[]`.
  2. **`admin-hub.astro` & `provider-queue.astro`:** Read `applicationRef` instead of `referenceCode`, and `provider-queue.astro` reads `creditOf(app.garageId)?.metrics?.repaymentRatePct` (backend returns `onTimeRepayments` and `totalCreditPos`).
  3. **`workshop-portal.astro` & `b2b-parts.astro` (Credit Health Bar):** Read `credit?.creditScore` and `credit?.riskGrade` at top level, whereas `GET /api/b2b/credit` nests them inside `credit.account.creditScore` / `credit.account.riskGrade` (and `credit.bankDossier`). Also reference `credit?.account?.nextDueDate` and `credit?.nextTierGap`, which are not computed by `recompute_garage_credit()`.

---

## B. Backend API Documentation

### A. Garage Business Financing (`backend/app/modules/finance/router.py`, lines 513–755)
- **Status Enum (`GARAGE_FINANCING_STATUSES`):** `["Draft", "Submitted", "Under Review", "Documents Requested", "Approved", "Disbursed", "Rejected"]`.
- **Evidence Aggregator (`compute_garage_evidence`, lines 513–534):** Aggregates `repairOrders`, paid `invoices` sum, `bookings`, and verified `serviceRecords`.

1. **`get_garage_financing_evidence`** — `GET /api/garage-financing/evidence` (lines 537–562, `require_roles(["garage", "provider", "admin"])`)
   - **Query Params:** `garageId?` (defaults to caller's garage for `garage` role).
   - **Response (`200 OK`):** `{ "garage": { "_id", "name", "verified" }, "evidence": { "totalRepairOrders", "completedRepairOrders", "totalInvoices", "paidInvoicesCount", "verifiedPlatformRevenueBdt", "legacyBookingsCount", "verifiedServiceRecordsCount", "evidenceSource" } }`.
   - **Collections:** `garages`, `repairOrders`, `invoices`, `bookings`, `serviceRecords`.

2. **`list_garage_financing`** — `GET /api/garage-financing` (lines 565–592, `require_roles(["garage", "provider", "admin"])`)
   - **Query Params:** `page`, `limit`, `status?`. (`admin`/`provider`: all; `garage`: own `applicantId`).
   - **Response (`200 OK`):** `{ "statuses", "items", "pagination" }`. **Collections:** `garageFinancingApplications`.

3. **`create_garage_financing`** — `POST /api/garage-financing` (`201 Created`, lines 595–662, `require_roles(["garage", "admin"])`)
   - **Request Body (JSON):** `{ "garageId"?, "financingType": "equipment_financing|working_capital", "requestedAmount" (50k–50M), "tenureMonths" (6–84), "purpose", "tradeLicenseNo", "tinNumber", "yearsInOperation", "monthlyRevenueDeclaredBdt", "employeeCount", "bankAccountTitle", "saveAsDraft"?, "documents"?: [...] }`
   - **Logic:** Creates `GF-YYYY-XXXXXX`, attaches `compute_garage_evidence()`, validates & inserts `financingDocuments`, and dispatches `garage_financing.status_changed` if submitted.
   - **Collections:** `garages`, `garageFinancingApplications`, `financingDocuments`, `auditLogs`, `notifications`.

4. **`get_garage_financing`** — `GET /api/garage-financing/{id}` (lines 665–680, `require_roles(["garage", "provider", "admin"])`)
   - **Response (`200 OK`):** `{ "item", "documents", "statuses" }`. **Collections:** `garageFinancingApplications`, `financingDocuments`.

5. **`update_garage_financing`** — `PATCH /api/garage-financing/{id}` (lines 683–755, `require_roles(["garage", "provider", "admin"])`)
   - **Request Body (`action`):**
     - `"upload_document"`: Validates via `validate_attachment` and inserts into `financingDocuments`.
     - `"verify_document"` (`admin`/`provider` only): Updates `verificationStatus` (`verified | rejected | pending_verification`) and `remarks`.
     - `"submit"`: Moves `"Draft"` -> `"Submitted"` and appends `timeline`.
     - `"review_status"` (`admin`/`provider` only): Advances `status` within `GARAGE_FINANCING_STATUSES`, appends `timeline`, and dispatches `garage_financing.status_changed`.
   - **Collections:** `garageFinancingApplications`, `financingDocuments`, `auditLogs`, `notifications`.

### B. B2B Trade Credit Workflow (`backend/app/modules/workshop/router.py`, lines 884–1090 + `b2b_credit.py`)
- **Credit Scoring Engine (`backend/app/modules/workshop/b2b_credit.py`, lines 1–258):**
  - `evaluate_credit_metrics()`: Computes 0–100 `creditScore` (`repayment` 40 + `volumeConsistency` 35 + `kycTenure` 15 + `disputes` 10), `riskGrade` (`A >= 80`, `B >= 65`, `C >= 45`, `D < 45`), and tier (`locked`, `starter`: <= ৳25k/14d, `growth`: <= ৳75k/14d, `pro`: <= ৳200k/21d). Overdue POs force `status = "frozen_overdue"`.
  - `recompute_garage_credit()`: Aggregates 90-day paid `invoices`, `trade_credit` `partsPurchaseOrders`, open `complaints`, and `garages` KYC/tenure; upserts `garageCreditAccounts`; logs `limit_change` in `creditLedgerEntries`; and builds `bankDossier` (`recommendedBankWorkingCapitalBdt = 60%` of 90-day volume).

6. **`get_b2b_credit`** — `GET /api/b2b/credit` (lines 884–915, `require_roles(["garage", "mechanic", "provider", "admin"])`)
   - **Query Params:** `all` (`"true"` -> returns `{ "items": [...] }` for `admin`/`provider`), `garageId?`.
   - **Response (`200 OK`, single garage):** `{ "account", "bankDossier", "ledger" (last 30 creditLedgerEntries) }`.
   - **Collections:** `garageCreditAccounts`, `creditLedgerEntries`, `garages`, `invoices`, `partsPurchaseOrders`, `complaints`.

7. **`update_b2b_credit`** — `POST /api/b2b/credit` (lines 918–956, `require_roles(["garage", "admin"])`)
   - **Request Body (JSON):** `{ "garageId"?, "action"?: "set_kyc" (admin only), "kycVerified"?, "status"?: "active|suspended|locked", "overrideLimitBdt"? (0–5M) }`.
   - **Response (`200 OK`):** `{ "ok": true, "account", "bankDossier" }`. **Collections:** `garageCreditAccounts`, `creditLedgerEntries`, `auditLogs`.

8. **`repay_b2b_credit`** — `POST /api/b2b/credit/repay` (`201 Created`, lines 959–1019, `require_roles(["garage", "admin"])` + `assert_garage_access`)
   - **Request Body (JSON):** `{ "poId": "<oid>" }`
   - **Logic:** Initiates PayStation checkout (`MS-B2B-YYYYMMDD-XXXXXX`, `purpose: "b2b_credit_repayment"`) via `initiate_paystation_payment()`. On PayStation verification callback (`payments/router.py:79–101`), marks PO `paid`, restores `garageCreditAccounts` balance, records a `"repayment"` entry in `creditLedgerEntries`, and calls `recompute_garage_credit()`.
   - **Response (`201 Created`):** `{ "payment", "paymentUrl", "mode" }`. **Collections:** `partsPurchaseOrders`, `payments`, `auditLogs`.

9. **`check_b2b_overdue`** — `POST /api/b2b/credit/overdue-check` (lines 1022–1090, `require_roles(["admin"])`)
   - **Logic:** Scans unpaid/overdue `trade_credit` POs, marks past-due POs `"overdue"`, freezes delinquent garages via `recompute_garage_credit()`, and dispatches `b2b_credit.overdue`, `b2b_credit.due_today`, and `b2b_credit.due_soon_3d` notifications.
   - **Response (`200 OK`):** `{ "ok": true, "scanned", "markedOverdue", "frozenGarages", "remindersSent" }`.

### How to Modify or Extend the API
- **Adjust credit tier limits or scoring weights:** Edit `evaluate_credit_metrics()` in `backend/app/modules/workshop/b2b_credit.py`.
- **Important Considerations:** `recompute_garage_credit()` is automatically triggered by 3 external flows: `payments/router.py` (service invoice & B2B repayment settlement), `workshop/router.py` (new trade-credit PO & overdue check), and `garages/router.py` (warranty complaint creation/resolution). Keep it fast and idempotent.

---

## C. Frontend Page Documentation

| Page / Component | Exact File Location | Purpose & Key UI Elements | Backend APIs Used |
| :--- | :--- | :--- | :--- |
| **Garage Business Financing Portal** | `frontend/src/pages/garage-financing.astro` | Platform-verified revenue evidence banner, equipment/working-capital application form (draft/submit + base64 file upload), application list, document verification panel, and provider/admin status controls. | `GET /api/garage-financing/evidence`, `GET/POST /api/garage-financing`, `GET/PATCH /api/garage-financing/{id}` |
| **B2B Parts & Trade Credit Portal** | `frontend/src/pages/b2b-parts.astro` | Credit health bar, trade-credit checkout option, unpaid PO PayStation repayment button (redirects to `paymentUrl`), and Credit Ledger tab. | `GET /api/b2b/credit`, `POST /api/b2b/credit/repay`, `GET /api/b2b/catalog`, `GET/POST /api/b2b/orders` |
| **Provider Underwriting Desk (Garage Credit Tab)** | `frontend/src/pages/provider-queue.astro` | Tab 1 ("Garage Credit Lines") displays Bank Dossier strip (Credit Score, Risk Grade, 30d/90d volume, KYC/disputes) and inline Approve / Mark Disbursed / Reject actions. | `GET /api/garage-financing`, `GET /api/b2b/credit?all=true`, `PATCH /api/garage-financing/{id}` |
| **Admin Hub (B2B Credit & Queues)** | `frontend/src/pages/admin-hub.astro` | Tab 0 ("B2B Supply & Credit") for KYC/limit overrides and one-click Overdue Credit Scan; Tab 1 ("Review Queues") for garage financing applications. | `GET /api/b2b/credit?all=true`, `POST /api/b2b/credit`, `POST /api/b2b/credit/overdue-check`, `GET /api/garage-financing` |
| **Workshop Portal (Credit Bar)** | `frontend/src/pages/workshop-portal.astro` | Displays persistent top Credit & Parts Health Bar and controls `trade_credit` eligibility in the inline wholesale parts drawer. | `GET /api/b2b/credit` |

---

## D. Backend-Frontend Connection

```text
Frontend Page (garage-financing.astro, b2b-parts.astro, provider-queue.astro, admin-hub.astro, workshop-portal.astro)
    │
    ▼
Alpine.js Controller + window.msApi (frontend/public/js/api.js)
    │  GET/POST/PATCH /api/garage-financing*  |  GET/POST /api/b2b/credit*  |  POST /api/b2b/credit/repay
    ▼
FastAPI Finance & Workshop Routers (finance/router.py & workshop/router.py)
    │  - compute_garage_evidence() -> aggregates repairOrders, paid invoices, serviceRecords
    │  - b2b_credit.py -> evaluate_credit_metrics(), recompute_garage_credit(), bankDossier
    ▼
MongoDB Atlas & External Services
    │  - Collections: garageFinancingApplications, financingDocuments, garageCreditAccounts, creditLedgerEntries, partsPurchaseOrders, invoices, complaints, payments, auditLogs
    │  - PayStation API (initiate_paystation_payment -> callback restores credit balance & ledger)
    │  - Notifications Engine (garage_financing.status_changed, b2b_credit.overdue / due_today / due_soon_3d)
    ▼
JSON Response ({ item, documents, evidence } / { account, bankDossier, ledger } / { paymentUrl })
    │
    ▼
Frontend UI Update (Evidence banner, Credit Score health bar, Bank Dossier underwriting desk, and PayStation repayment redirect)
```
