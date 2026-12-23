# Sadman Rahman — Feature Documentation

This folder contains the backend and frontend technical documentation for all four functional requirements assigned to **Sadman Rahman** in the MotoSheba platform.

## Assigned Features

| # | Feature Name | Implementation Status | Documentation |
| :- | :--- | :--- | :--- |
| 1 | **Garage Profiling, Bays & B2B Inventory** | Partially Implemented *(garages, bookings, quotations, & B2B catalog/orders implemented; no CRUD APIs for `serviceBays`/`mechanics` or garage edit/delete; `staff.astro` is static)* | [Garage_Profiling_Bays_and_B2B_Inventory.md](./Garage_Profiling_Bays_and_B2B_Inventory.md) |
| 2 | **Hybrid Document & Odometer OCR Engine (API Feature)** | Fully Implemented *(browser Tesseract.js `ben+eng` + PDF.js, server regex parser, Google Cloud Vision odometer OCR + fallback, TTL document signing)* | [Hybrid_Document_and_Odometer_OCR_Engine.md](./Hybrid_Document_and_Odometer_OCR_Engine.md) |
| 3 | **Service Appointment & Calendar Synchronization (API Feature)** | Fully Implemented *(real-time slots, 409 conflict checks, auto repair-order creation, Google Calendar v3 OAuth2 + mock fallback; minor UI field mismatches & config secret note)* | [Service_Appointment_and_Calendar_Synchronization.md](./Service_Appointment_and_Calendar_Synchronization.md) |
| 4 | **Vehicle Loan Origination & Provider Underwriting Workflow** | Fully Implemented *(simulated provider adapter + 7-stage vehicle-backed loan origination & independent ownership verification; minor UI field mismatches noted)* | [Vehicle_Loan_Origination_and_Provider_Underwriting_Workflow.md](./Vehicle_Loan_Origination_and_Provider_Underwriting_Workflow.md) |

## Shared Architecture Overview

- **Backend Framework:** FastAPI (`backend/app/main.py`) with async PyMongo (`backend/app/core/database.py`) on MongoDB Atlas.
- **Authorization Helpers:** `require_auth`, `require_roles(...)`, `get_optional_user` (`backend/app/core/dependencies.py`), plus garage-scoped access checks `assert_garage_access()` and `get_accessible_garage_ids()` (`backend/app/core/security.py`).
- **Frontend Transport:** Astro pages + Alpine.js + `window.msApi` (`frontend/public/js/api.js`), proxied to FastAPI via `/api` (`frontend/astro.config.mjs`).
