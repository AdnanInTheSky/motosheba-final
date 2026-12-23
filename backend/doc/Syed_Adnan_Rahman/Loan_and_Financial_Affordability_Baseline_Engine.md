# Loan & Financial Affordability Baseline Engine

## A. Feature Information

- **Feature Name:** Loan & Financial Affordability Baseline Engine
- **Responsible Member:** Syed Adnan Rahman
- **Brief Description:** Provides deterministic server-side auto loan EMI calculations, persistent per-user financial affordability baseline profiles (monthly income, existing debt, down payment, employment type/tenure, credit category), and post-loan Debt-to-Income (DTI) ratio evaluation used by both the standalone Loan Calculator and the Rule-Based Financing Matcher.
- **Current Implementation Status:** **Partially Implemented** — All backend math (`validation.py`, `matcher_engine.py`) and API endpoints (`/api/finance/calculate`, `/api/matcher/profile`) are complete and deterministic, **but there are JSON contract mismatches with the frontend pages**:
  1. **`loan-calculator.astro` vs `POST /api/finance/calculate`:** Backend returns a flat object (`{ vehiclePrice, downPayment, principal, annualRatePct, termMonths, monthlyEmi, totalInterest, processingFee, totalPayable }`), whereas `loan-calculator.astro` reads nested `data.result.monthlyPayment`, `data.result.principal`, `data.result.totalInterest`, `data.result.totalRepayment`, `data.result.processingFee`, `data.result.upfrontTotal`, `data.formula`, and `data.assumptions` (causing displayed values to fall back to `৳0`).
  2. **`matcher.astro` vs `/api/matcher/profile`:** Frontend sends/reads `existingMonthlyObligations` and `availableDownPayment`, while `normalize_financial_profile()` (`matcher_engine.py:478–490`) expects `existingMonthlyDebt` and `downPayment` (defaulting missing keys to `0`).
  3. **`matcher.astro` vs `POST /api/matcher/evaluate`:** Backend returns flat `financing[]` / `insurance[]` arrays (`score`, `status`, `emi`, `hardFails`, `softFlags`), whereas `matcher.astro` expects `{ results, summary, profile, disclaimer }` and item keys `eligibilityStatus`, `matchScore`, `financingSummary`, `scoreBreakdown`.

---

## B. Backend API Documentation

All endpoints reside in `backend/app/modules/finance/router.py`, backed by `backend/app/utils/validation.py` and `backend/app/modules/finance/matcher_engine.py`.

### 1. Deterministic Loan EMI Calculator
- **API / Function Name:** `calculate_finance_emi`
- **HTTP Method / Route:** `POST /api/finance/calculate` (`backend/app/modules/finance/router.py`, lines 352–360)
- **Purpose & Functionality:** Stateless reducing-balance EMI calculation delegated to `calculate_loan()` (`backend/app/utils/validation.py:31–67`).
- **Request Body (JSON):**
  - `vehiclePrice` (clamped `50,000–500,000,000`, default `1,500,000`)
  - `downPayment` (clamped `0` to `0.9 * vehiclePrice`, default `0`)
  - `annualRatePct` (clamped `0–40`, default `11.5`)
  - `termMonths` (clamped `6–120`, default `60`)
  - `processingFeePct` (clamped `0–10`, default `1.0`)
- **Formula (`validation.py:44–53`):** `principal = max(0, price - dp)`; `r = rate / 100 / 12`; `emi = principal / months` if `r == 0` else `(principal * r * (1+r)^months) / ((1+r)^months - 1)`; `processingFee = principal * fee_pct / 100`.
- **Response Structure (`200 OK`):**
  ```json
  {
    "vehiclePrice": 4500000, "downPayment": 900000, "principal": 3600000,
    "annualRatePct": 11.25, "termMonths": 60, "monthlyEmi": 78722,
    "totalInterest": 1123320, "processingFee": 36000, "totalPayable": 4759320
  }
  ```
- **Database Collections:** None (stateless).
- **Auth & Authorization:** Public.

### 2. Get Saved Financial Baseline Profile (Shared with Matcher)
- **API / Function Name:** `get_matcher_profile`
- **HTTP Method / Route:** `GET /api/matcher/profile` (`backend/app/modules/finance/router.py`, lines 296–302)
- **Purpose & Functionality:** Retrieves the authenticated user's persisted financial baseline from `financialProfiles`.
- **Response (`200 OK`):** `{ "profile": { "_id", "userId", "monthlyIncome", "existingMonthlyDebt", "downPayment", "preferredTenureMonths", "employmentType", "employmentYears", "creditCategory", "createdAt", "updatedAt" } | null }`
- **Database Collections:** `financialProfiles` (read)
- **Auth & Authorization:** `Depends(require_auth)`.

### 3. Save / Upsert Financial Baseline Profile (Shared with Matcher)
- **API / Function Name:** `save_matcher_profile`
- **HTTP Method / Route:** `POST / PUT / PATCH /api/matcher/profile` (`backend/app/modules/finance/router.py`, lines 305–320)
- **Request Body (JSON):** Normalized by `normalize_financial_profile()` (`matcher_engine.py:478–490`): `monthlyIncome` (`0–100M`), `existingMonthlyDebt` (`0–50M`), `downPayment` (`0–200M`), `preferredTenureMonths` (`6–120`, default `60`), `employmentType` (`salaried | govt_service | business_owner | self_employed | freelancer | retired | student | unemployed`), `employmentYears` (`0–60`, default `1`), `creditCategory` (`excellent | good | fair | building | limited | not_assessed`).
- **Response (`200 OK`):** `{ "ok": true, "profile": { ... } }`
- **Database Collections:** `financialProfiles` (upsert), `auditLogs` (`matcher.profile_save`)
- **Auth & Authorization:** `Depends(require_auth)`.

### Core Affordability & DTI Helpers (`backend/app/modules/finance/matcher_engine.py`)
- `calculate_emi(principal, annual_rate_pct, term_months, processing_fee_pct=1.0)` (lines 207–224): Returns `{ principal, monthlyEmi, totalInterest, processingFee, totalPayable }`.
- `evaluate_financing_product(product, vehicle, profile)` (lines 227–379): Computes post-loan DTI `dti_pct = (existing_debt + monthlyEmi) / monthly_income * 100` (100% if income `<= 0`), evaluates hard-fail gates and a 100-point rubric (Income 25, Down Payment 20, Vehicle Eligibility 20, DTI 20, Tenure 15), and classifies `Eligible` / `Potentially Eligible` / `Not Eligible`.

### How to Modify or Extend the API
- **Fix `loan-calculator.astro` contract:** Either wrap `calculate_finance_emi` output with `{ result: { monthlyPayment, totalRepayment, upfrontTotal, ... }, formula, assumptions }` or update `loan-calculator.astro` to read the flat keys directly.
- **Fix `matcher.astro` profile keys:** Support fallback aliases `raw.get("existingMonthlyDebt") or raw.get("existingMonthlyObligations")` and `raw.get("downPayment") or raw.get("availableDownPayment")` inside `normalize_financial_profile()`.
- **Important Considerations:** `calculate_loan()` (`validation.py`) and `calculate_emi()` (`matcher_engine.py`) implement the same formula independently; keep both synchronized if changing rounding or fee rules.

---

## C. Frontend Page Documentation

| Page / Component | Exact File Location | Purpose & Key UI Elements | Backend APIs Used |
| :--- | :--- | :--- | :--- |
| **Auto Loan EMI Calculator** | `frontend/src/pages/loan-calculator.astro` | Standalone calculator with inputs for Vehicle Price (`?price=` prefill, auto-sets 20% down payment), Down Payment, Annual Rate, Tenure (24–72 mo), Processing Fee; displays EMI, interest, upfront total, formula/assumptions, and links to `/finance-apply` and `/lenders`. | `POST /api/finance/calculate` |
| **Financing & Insurance Matcher (Profile & Baseline Tab)** | `frontend/src/pages/matcher.astro` | Tab 1 financial baseline form (income, existing obligations, employment type/years, available down payment, preferred tenure, credit category, Save Profile) and Tab 2 affordability-scored financing match cards. | `GET /api/matcher/profile`, `POST /api/matcher/profile`, `POST /api/matcher/evaluate` |

---

## D. Backend-Frontend Connection

```text
Frontend Page (loan-calculator.astro, matcher.astro)
    │
    ▼
Alpine.js Form Controller + window.msApi (frontend/public/js/api.js)
    │  POST /api/finance/calculate  |  GET/POST /api/matcher/profile  |  POST /api/matcher/evaluate
    ▼
FastAPI Finance Router (backend/app/modules/finance/router.py)
    │
    ▼
Affordability & EMI Math Engines
    │  - backend/app/utils/validation.py -> calculate_loan()
    │  - backend/app/modules/finance/matcher_engine.py -> normalize_financial_profile(), calculate_emi(), evaluate_financing_product()
    ▼
MongoDB Atlas (financialProfiles, auditLogs)  [stateless for /api/finance/calculate]
    │
    ▼
JSON Response ({ vehiclePrice, principal, monthlyEmi, totalInterest, ... } / { ok, profile })
    │
    ▼
Frontend UI Update (EMI breakdown card, saved baseline form, and DTI-scored match cards)
```
