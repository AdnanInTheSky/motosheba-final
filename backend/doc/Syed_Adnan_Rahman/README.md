# Syed Adnan Rahman — Feature Documentation

This folder contains the backend and frontend technical documentation for all four functional requirements assigned to **Syed Adnan Rahman** in the MotoSheba platform.

## Assigned Features

| # | Feature Name | Implementation Status | Documentation |
| :- | :--- | :--- | :--- |
| 1 | **Loan & Financial Affordability Baseline Engine** | Partially Implemented *(backend EMI/DTI math & profile persistence complete; frontend JSON contract mismatches on `loan-calculator.astro` & `matcher.astro`)* | [Loan_and_Financial_Affordability_Baseline_Engine.md](./Loan_and_Financial_Affordability_Baseline_Engine.md) |
| 2 | **150-Point Digital Inspection & PDF Passport Exporter** | Partially Implemented *(backend 150-point template, locking, history compilation, comparison & ReportLab PDF export complete; frontend checklist/summary field-name mismatches)* | [150-Point_Digital_Inspection_and_PDF_Passport_Exporter.md](./150-Point_Digital_Inspection_and_PDF_Passport_Exporter.md) |
| 3 | **PayStation Payment Gateway & Safe Settlement (API Feature)** | Fully Implemented *(PayStation Bangladesh live/sandbox client, local simulator fallback, server-side verification, webhook, atomic idempotent multi-module settlement, receipts & refunds)* | [PayStation_Payment_Gateway_and_Safe_Settlement.md](./PayStation_Payment_Gateway_and_Safe_Settlement.md) |
| 4 | **Insurance Quote, Policy & Claims Lifecycle Manager** | Partially Implemented *(all 12 backend endpoints complete; `renewals.astro` is static with no API calls, plus field mismatches on `insurance-quote.astro` & `insurance-hub.astro`)* | [Insurance_Quote_Policy_and_Claims_Lifecycle_Manager.md](./Insurance_Quote_Policy_and_Claims_Lifecycle_Manager.md) |

## Shared Architecture Overview

- **Backend Framework:** FastAPI (`backend/app/main.py`) with async PyMongo (`backend/app/core/database.py`) on MongoDB Atlas.
- **PDF & Payment Integrations:** ReportLab (`backend/app/modules/inspections/pdf_export.py`) for A4 PDF passport exports; PayStation Bangladesh API (`backend/app/integrations/paystation.py`) with automatic local sandbox simulator fallback.
- **Frontend Transport:** Astro pages + Alpine.js + `window.msApi` (`frontend/public/js/api.js`), proxied via `/api` (`frontend/astro.config.mjs`).
