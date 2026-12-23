# Tasnima Bintey Khaled — Feature Documentation

This folder contains the backend and frontend technical documentation for all four functional requirements assigned to **Tasnima Bintey Khaled** in the MotoSheba platform.

## Assigned Features

| # | Feature Name | Implementation Status | Documentation |
| :- | :--- | :--- | :--- |
| 1 | **Central Vehicle, Digital Passport & Discovery Hub** | Partially Implemented *(vehicle passport, public PII-redacted sharing, predictive health & OCR backend complete; frontend field mismatches on `health-dashboard.astro` & `sos-dispatch.astro`)* | [Central_Vehicle_Digital_Passport_and_Discovery_Hub.md](./Central_Vehicle_Digital_Passport_and_Discovery_Hub.md) |
| 2 | **AI Cross-Check, Duplicate Chassis & Discrepancy Portal** | Fully Implemented *(AI extraction, cross-check, duplicate-chassis detection, human-in-the-loop admin review queue, precision/FP metrics, verification & audit logs)* | [AI_Cross-Check_Duplicate_Chassis_and_Discrepancy_Portal.md](./AI_Cross-Check_Duplicate_Chassis_and_Discrepancy_Portal.md) |
| 3 | **9-Stage Garage Workshop Management & Invoicing Portal** | Partially Implemented *(backend 9-stage orders, job cards, labor/parts, idempotent invoicing & passport sync complete; frontend quick-action stage & field-name mismatches)* | [9-Stage_Garage_Workshop_Management_and_Invoicing_Portal.md](./9-Stage_Garage_Workshop_Management_and_Invoicing_Portal.md) |
| 4 | **Garage Business Financing & B2B Credit Workflow** | Partially Implemented *(backend financing lifecycle, platform evidence aggregator, B2B credit scoring engine, PayStation repayment & overdue scanner complete; frontend field-name mismatches)* | [Garage_Business_Financing_and_B2B_Credit_Workflow.md](./Garage_Business_Financing_and_B2B_Credit_Workflow.md) |

## Shared Architecture Overview

- **Backend Framework:** FastAPI (`backend/app/main.py`) with async PyMongo (`backend/app/core/database.py`) on MongoDB Atlas.
- **Core Services:** `predictive.py` (Dhaka traffic-adjusted maintenance engine), `document_parser.py` (Bengali+English OCR parser), `b2b_credit.py` (0–100 garage credit scoring & bank dossier), `notifications/service.py`, and `core/security.py` (`write_audit_log`, `assert_garage_access`).
- **Frontend Transport:** Astro pages + Alpine.js + `window.msApi` (`frontend/public/js/api.js`), proxied via `/api` (`frontend/astro.config.mjs`).
