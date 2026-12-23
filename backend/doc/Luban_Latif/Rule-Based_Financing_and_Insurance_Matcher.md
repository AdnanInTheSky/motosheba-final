# Rule-Based Financing & Insurance Matcher

## A. Feature Information

- **Feature Name:** Rule-Based Financing & Insurance Matcher
- **Responsible Member:** Luban Latif
- **Brief Description:** Deterministic, rule-based eligibility and scoring engine that evaluates a buyer's financial profile and target vehicle (from marketplace listings, registered vehicles, or manual entry) against active financing products and insurance policies. Produces 100-point match scores, EMI/DTI calculations, insurance premium breakdowns (including age loading, NCB discount, VAT, and stamp duty), evaluation history, and provider/admin catalog management.
- **Current Implementation Status:** **Partially Implemented** — The backend rule engine (`matcher_engine.py`) and all 11 matcher API endpoints in `finance/router.py` are **fully implemented** with automatic seed data (6 financing products + 6 insurance policies). The frontend SPA (`matcher.astro`) is built, **but has JSON request/response contract mismatches** with the FastAPI backend:
  1. **Profile payload keys:** `matcher.astro` sends `existingMonthlyObligations` and `availableDownPayment`, while `normalize_financial_profile()` (`matcher_engine.py:482–490`) reads `existingMonthlyDebt` and `downPayment` (defaulting the missing keys to `0`).
  2. **Vehicle payload keys:** `matcher.astro` sends `vehicle.manufacturingYear`, while `matcher_engine.py` reads `vehicle.year` (defaulting to current UTC year).
  3. **Evaluation response shape:** Backend returns flat lists (`financing: [...]`, `insurance: [...]`) with keys `score`, `status`, `hardFails`, `softFlags`, `emi`, `premium`, whereas `matcher.astro` expects nested objects (`evalResult.financing.results`, `evalResult.financing.summary`, `item.eligibilityStatus`, `item.matchScore`, `item.scoreBreakdown`, `item.financingSummary`, `evalResult.insurance.results`, `pol.estimatedPremium`).
  4. **History response keys:** Backend stores `vehicle`, `profile`, `financing`, `insurance`, whereas `matcher.astro` reads `h.vehicleSnapshot`, `h.profileSnapshot`, `h.topFinancingMatch`, `h.topInsuranceMatch`.
  5. **Coverage enum mismatch:** `matcher.astro` uses `"zero_depreciation"`, whereas `matcher_engine.py` uses `"zero_dep"`.

---

## B. Backend API Documentation

All matcher endpoints live in `backend/app/modules/finance/router.py` and delegate scoring/math to `backend/app/modules/finance/matcher_engine.py`. On first request, `_ensure_matcher_seeds(db)` (`finance/router.py:48–60`) auto-seeds 6 `SAMPLE_FINANCING_PRODUCTS` and 6 `SAMPLE_INSURANCE_POLICIES` if those collections are empty.

### 1. Evaluate Financing & Insurance Matches
- **API / Function Name:** `evaluate_matches`
- **HTTP Method:** `POST`
- **Full Route:** `/api/matcher/evaluate`
- **Source File:** `backend/app/modules/finance/router.py` (lines 66–143)
- **Purpose & Functionality:** Resolves the target vehicle (from `listingId`, `vehicleId`, or inline `vehicle`), merges inline `profile` over the authenticated user's saved `financialProfiles`, evaluates all active `financingProducts` and/or `insurancePolicies` via `evaluate_financing_product()` and `evaluate_insurance_policy()`, sorts results by eligibility & score, and optionally saves the run to `matchingResults`.
- **Request Body (JSON):**
  ```json
  {
    "mode": "both",
    "listingId": "optional-oid",
    "vehicleId": "optional-oid",
    "vehicle": { "price": 2500000, "year": 2020, "category": "sedan", "condition": "reconditioned", "usage": "personal", "engineCc": 1500 },
    "profile": { "monthlyIncome": 150000, "existingMonthlyDebt": 10000, "downPayment": 500000, "employmentType": "salaried", "employmentYears": 3, "preferredTenureMonths": 60 },
    "insurancePreferences": { "coverageType": "comprehensive", "claimFreeYears": 2 },
    "saveHistory": true
  }
  ```
- **Response Structure (`200 OK`):**
  ```json
  {
    "evaluatedAt": "ISO-8601",
    "historyId": "oid-or-null",
    "vehicle": {},
    "financing": [{ "productId": "...", "code": "...", "institutionName": "...", "productName": "...", "interestRatePct": 11.5, "effectiveTenureMonths": 60, "loanAmount": 2000000, "dtiPct": 34.2, "score": 88, "status": "Eligible", "hardFails": [], "softFlags": [], "emi": {} }],
    "insurance": [{ "policyId": "...", "code": "...", "providerName": "...", "policyName": "...", "coverageType": "comprehensive", "deductibleAmount": 10000, "score": 95, "status": "Eligible", "hardFails": [], "softFlags": [], "premium": {} }]
  }
  ```
- **Database Collections:** `financingProducts`, `insurancePolicies`, `listings`, `vehicles`, `financialProfiles`, `matchingResults` (insert if authenticated), `auditLogs` (`matcher.evaluate`)
- **Auth & Authorization:** `Depends(get_optional_user)`. If `vehicleId` is provided, enforces owner/admin or `publicPassportEnabled` check.
- **Internal Dependencies:** `matcher_engine.py` (`calculate_emi`, `evaluate_financing_product`, `calculate_policy_premium`, `evaluate_insurance_policy`, `normalize_financial_profile`). No external APIs.

### 2. Financing Products Catalog (List, Create, Update)
- **Endpoints (`backend/app/modules/finance/router.py`):**
  - `GET /api/matcher/financing-products` — `list_financing_products` (lines 146–163): `get_optional_user` (`includeInactive=true` honored only for `admin`/`provider`). Returns `{ "items": [...] }` sorted by `interestRatePct` asc.
  - `POST /api/matcher/financing-products` — `create_financing_product` (lines 166–206, `201 Created`): `require_roles(["provider", "admin"])`. Body includes `institutionName`, `productName`, `code`, `minAmount`, `maxAmount`, `minMonthlyIncome`, `minDownPaymentPct`, `interestRatePct`, `processingFeePct`, `minTenureMonths`, `maxTenureMonths`, `maxDtiPct`, `maxVehicleAge`, `minEmploymentYears`, `allowedEmploymentTypes`, `allowedVehicleCategories`, `allowedConditions`, `allowedUsages`, `active`. Logs `matcher.financing_product_create`.
  - `PATCH /api/matcher/financing-products` — `update_financing_product` (lines 209–229): `require_roles(["provider", "admin"])`. Body `id` or `productId` + optional `active`, `interestRatePct`, `minMonthlyIncome`, `minDownPaymentPct`, `maxVehicleAge`.
- **Database Collections:** `financingProducts`, `auditLogs`

### 3. Insurance Policies Catalog (List, Create, Update)
- **Endpoints (`backend/app/modules/finance/router.py`):**
  - `GET /api/matcher/insurance-policies` — `list_matcher_policies` (lines 232–244): `get_optional_user` (`includeInactive=true` for `admin`/`provider`). Returns `{ "items": [...] }`.
  - `POST /api/matcher/insurance-policies` — `create_matcher_policy` (lines 247–273, `201 Created`): `require_roles(["provider", "admin"])`. Body: `providerName`, `policyName`, `code`, `coverageType`, `allowedVehicleCategories`, `allowedUsages`, `maxVehicleAge`, `deductibleAmount`, `premiumRules`, `active`.
  - `PATCH /api/matcher/insurance-policies` — `update_matcher_policy` (lines 276–297): `require_roles(["provider", "admin"])`. Body: `id` or `policyId` + optional `active`, `deductibleAmount`, `maxVehicleAge`.
- **Database Collections:** `insurancePolicies`

### 4. Financial Profile (Shared with Affordability Engine)
- **Endpoints (`backend/app/modules/finance/router.py`):**
  - `GET /api/matcher/profile` — `get_matcher_profile` (lines 300–306, `require_auth`): Returns `{ "profile": {...} }` from `financialProfiles`.
  - `POST / PUT / PATCH /api/matcher/profile` — `save_matcher_profile` (lines 309–325, `require_auth`): Normalizes and upserts the user's `financialProfiles` document. Logs `matcher.profile_save`.
- **Database Collections:** `financialProfiles`, `auditLogs`

### 5. Matching History (List & Delete)
- **Endpoints (`backend/app/modules/finance/router.py`):**
  - `GET /api/matcher/history` — `list_matcher_history` (lines 328–336, `require_auth`): Lists up to 50 saved evaluations (`all=true` returns all users' runs for `admin`).
  - `DELETE /api/matcher/history?id=<oid>` — `delete_matcher_history` (lines 339–351, `require_auth`): Deletes a matching run owned by the user (or any run for `admin`).
- **Database Collections:** `matchingResults`

### 6. Related Finance Endpoints
- `POST /api/finance/calculate` — `calculate_finance_emi` (`finance/router.py:357–365`, public): Deterministic EMI calculation (shared with Loan & Financial Affordability Baseline Engine).
- `GET /api/providers` — `list_providers` (`finance/router.py:368–375`, public): Query `type` (`lender` or `insurer`) against `providers` collection (consumed by `lenders.astro`).

### Rule Engine Internals (`backend/app/modules/finance/matcher_engine.py`)
- **Financing Scoring (100 pts):** Hard checks (`active`, `minAmount <= loanAmount <= maxAmount`, `employmentType`, `employmentYears >= minEmploymentYears * 0.6`). Weighted score: Income (25), Down Payment (20), Vehicle Eligibility (20: category 8, age 7, condition 3, usage 2), Post-loan DTI (20), Tenure match (15). Status: `"Not Eligible"` (any `hardFails`), `"Potentially Eligible"` (`softFlags` or `score < 70`), else `"Eligible"`.
- **Insurance Premium & Scoring (100 pts):** `effRate = baseRate + min(maxAgeLoading, age * ageLoadingPerYear) + commercialLoading`; `gross = price * effRate / 100 + ccSurcharge`; `ncbDiscount = min(ncbMaxPct, ncbYears * 5)%`; `netBeforeVat = max(minPremium, gross - ncbDiscount)`; adds `vatPct` (15%) + `stampDuty` (BDT 500). Score: Category (30), Usage (20), Vehicle Age (25), Coverage Type match (25).

### How to Modify or Extend the API
- **Resolve the frontend/backend contract mismatch:** Either add field aliases in `normalize_financial_profile()` (`existingMonthlyObligations`, `availableDownPayment`) and wrap `evaluate_matches` output to match `matcher.astro`, OR update `matcher.astro` to read the flat FastAPI response keys.
- **Add new scoring weights or seeded products:** Edit `SAMPLE_FINANCING_PRODUCTS`, `SAMPLE_INSURANCE_POLICIES`, `evaluate_financing_product()`, or `evaluate_insurance_policy()` in `backend/app/modules/finance/matcher_engine.py`.
- **Important Considerations:** `_ensure_matcher_seeds()` only inserts when the collection count is `0`. Adding new seed items to an already populated database requires either an admin `POST` or a manual migration.

---

## C. Frontend Page Documentation

| Page / Component | Exact File Location | Purpose & Key UI Elements | Backend APIs Used |
| :--- | :--- | :--- | :--- |
| **Financing & Insurance Matcher SPA** | `frontend/src/pages/matcher.astro` | 6-tab Alpine.js app (`matcherApp()`): (1) Profile & Vehicle Setup (select from marketplace listings, own vehicles, or manual inputs); (2) Financing Matches; (3) Insurance Matches; (4) Side-by-side comparison of up to 3 policies; (5) Saved Matching History with delete; (6) Provider/Admin Product & Policy Catalog Manager. | `GET /api/listings?limit=30`, `GET /api/vehicles`, `GET/POST /api/matcher/profile`, `POST /api/matcher/evaluate`, `GET/DELETE /api/matcher/history`, `GET/POST/PATCH /api/matcher/financing-products`, `GET/POST/PATCH /api/matcher/insurance-policies` |
| **Lenders Directory** | `frontend/src/pages/lenders.astro` | Displays lender institutions and loan product cards with links to `/finance-apply?providerId=...`. | `GET /api/providers?type=lender` |

### How to Modify Frontend Integration
- All matcher calls go through `window.msApi` in `matcher.astro`'s `matcherApp()`. To fix rendering of evaluation results and history, update the Alpine bindings in `matcher.astro` to match `evaluate_matches` (`evalResult.financing`, `evalResult.insurance`, `item.score`, `item.status`, `item.emi`, `pol.premium`) and send `existingMonthlyDebt`, `downPayment`, `vehicle.year`, and `coverageType: "zero_dep"`.

---

## D. Backend-Frontend Connection

```text
Frontend Page (frontend/src/pages/matcher.astro, lenders.astro)
    │
    ▼
Alpine.js matcherApp() + window.msApi (frontend/public/js/api.js)
    │  1. Bootstraps listings (/api/listings), user vehicles (/api/vehicles), saved profile (/api/matcher/profile)
    │  2. Submits evaluation payload -> POST /api/matcher/evaluate
    ▼
FastAPI Finance Router (backend/app/modules/finance/router.py)
    │  - _ensure_matcher_seeds(db)
    │  - Resolves vehicle (listing / vehicle / inline) & merges financialProfiles
    ▼
Rule Engine (backend/app/modules/finance/matcher_engine.py)
    │  - calculate_emi() & evaluate_financing_product() (100-pt score + DTI)
    │  - calculate_policy_premium() & evaluate_insurance_policy() (100-pt score + NCB/VAT)
    ▼
MongoDB Atlas (financingProducts, insurancePolicies, financialProfiles, matchingResults, listings, vehicles, auditLogs)
    │
    ▼
JSON Response ({ evaluatedAt, historyId, vehicle, financing[], insurance[] })
    │
    ▼
Frontend UI Update (matcher.astro renders Financing Matches, Insurance Matches, Compare, and History tabs)
```
