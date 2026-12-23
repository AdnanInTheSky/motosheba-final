# Luban Latif — Feature Documentation

This folder contains the backend and frontend technical documentation for all four functional requirements assigned to **Luban Latif** in the MotoSheba platform.

## Assigned Features

| # | Feature Name | Implementation Status | Documentation |
| :- | :--- | :--- | :--- |
| 1 | **Multi-Vendor Vehicle & Parts Catalog** | Fully Implemented *(minor UI/backend status-key mismatches noted)* | [Multi-Vendor_Vehicle_and_Parts_Catalog.md](./Multi-Vendor_Vehicle_and_Parts_Catalog.md) |
| 2 | **Rule-Based Financing & Insurance Matcher** | Partially Implemented *(backend complete; frontend contract mismatches noted)* | [Rule-Based_Financing_and_Insurance_Matcher.md](./Rule-Based_Financing_and_Insurance_Matcher.md) |
| 3 | **Geolocation & Interactive Workshop Locator (API Feature)** | Fully Implemented *(Google Maps Platform + Leaflet/OSM fallback)* | [Geolocation_and_Interactive_Workshop_Locator.md](./Geolocation_and_Interactive_Workshop_Locator.md) |
| 4 | **Automated Notification & Multi-Channel Dispatch Engine (API Feature)** | Fully Implemented *(BulkBDSMS + Resend + In-App; minor UI field mismatches noted)* | [Automated_Notification_and_Multi-Channel_Dispatch_Engine.md](./Automated_Notification_and_Multi-Channel_Dispatch_Engine.md) |

## Shared Architecture Overview

- **Backend Framework:** FastAPI (`backend/app/main.py`) with async PyMongo (`backend/app/core/database.py`) connected to MongoDB Atlas.
- **Authentication:** JWT (`HS256`) stored in an `HttpOnly` cookie (`ms_token`) or `Authorization: Bearer` header, enforced via `require_auth`, `require_roles(...)`, and `get_optional_user` in `backend/app/core/dependencies.py`.
- **Frontend Transport:** Static Astro pages (`frontend/src/pages/*.astro`) using Alpine.js and the shared `window.msApi` fetch wrapper (`frontend/public/js/api.js`), proxied to FastAPI via `/api` in `frontend/astro.config.mjs`.
- **Audit Logging:** State-changing endpoints record events in `auditLogs` via `write_audit_log()` (`backend/app/core/security.py`).
