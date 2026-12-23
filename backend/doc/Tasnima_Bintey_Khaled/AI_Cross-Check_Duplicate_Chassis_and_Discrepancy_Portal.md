# AI Cross-Check, Duplicate Chassis & Discrepancy Portal

## A. Feature Information

- **Feature Name:** AI Cross-Check, Duplicate Chassis & Discrepancy Portal
- **Responsible Member:** Tasnima Bintey Khaled
- **Brief Description:** Provides AI-assisted document extraction, cross-document discrepancy detection (`NAME_MISMATCH`, `CHASSIS_MISMATCH`, `AMOUNT_DISCREPANCY`), duplicate chassis detection across active marketplace listings (`DUPLICATE_CHASSIS_LISTING`), a human-in-the-loop admin flag review workflow (`confirmed` / `dismissed` / `pending`), live AI precision & false-positive rate metrics, profile verification, user role/status governance, and immutable audit log inspection.
- **Current Implementation Status:** **Fully Implemented** (all backend endpoints in `ai/router.py` and `admin/router.py`, document parser, duplicate-chassis check, AI precision/FP metrics, and all 5 connected frontend admin/review pages are live and properly wired).

---

## B. Backend API Documentation

### A. AI Extraction, Cross-Check & Flag Review (`backend/app/modules/ai/router.py`, prefix `/api/ai`)

1. **`ai_extract`** *(Shared with Sadman's OCR Engine)* — `POST /api/ai/extract` (`201 Created`, lines 20–73, `require_auth`)
   - **Purpose:** Parses browser-scanned OCR text (`documentType`, `ocrText`, `consent: true`) or pasted text (`documentText`) via `document_parser.py` (NFKC + Bengali digit `০-৯` normalization), inserts an `aiFlags` document with `extracted` fields and `AMBIGUOUS_*`/`UNREADABLE_*` flags, and logs `ai.extract`.
   - **Collections:** `aiFlags`, `auditLogs`.

2. **`ai_cross_check`** — `POST /api/ai/check` (`201 Created`, lines 76–157, `require_auth`)
   - **Purpose:** Compares declared application fields against extracted document fields and checks `listings` for duplicate chassis numbers (`status != "rejected"`).
   - **Request Body (JSON):** `{ "documentId"?, "applicationName", "documentName", "applicationChassis", "documentChassis", "applicationAmount", "documentAmount" }`
   - **Discrepancy Flags Generated:**
     - `NAME_MISMATCH` (`high`): case-insensitive mismatch between `applicationName` and `documentName`.
     - `CHASSIS_MISMATCH` (`high`): mismatch between uppercased `applicationChassis` and `documentChassis`.
     - `AMOUNT_DISCREPANCY` (`medium`): `abs(app - doc) / doc > 0.15` (>15% deviation).
     - `DUPLICATE_CHASSIS_LISTING` (`high`): `db["listings"].count_documents({"chassisNo": check_chassis, "status": {"$ne": "rejected"}}) > 1`.
   - **Response (`201 Created`):** `{ "item": { "_id", "targetType": "cross_check", "extracted", "flags", "reviewStatus": "pending" | "confirmed", ... } }`
   - **Collections:** `listings` (read count), `aiFlags` (insert), `auditLogs` (`ai.cross_check`).

3. **`get_ai_flags`** — `GET /api/ai/flags/{id}` (lines 160–180, `require_auth`)
   - **Purpose:** If `id == "all"`, returns up to 100 `aiFlags` (all for `admin`, own `ownerId` for others) as `{ "items": [...] }`. Otherwise returns single flag `{ "item": {...} }` (enforcing `admin` or `ownerId == user["id"]`).
   - **Collections:** `aiFlags`.

4. **`review_ai_flag`** — `PATCH /api/ai/flags/{id}` (lines 183–224, `require_roles(["admin"])`)
   - **Request Body (JSON):** `{ "reviewStatus": "confirmed" | "dismissed" | "pending", "note"?: "..." }`
   - **Response (`200 OK`):** `{ "item": { ... } }` (records `reviewedBy`, `reviewNote`, `reviewedAt`).
   - **Collections:** `aiFlags`, `auditLogs` (`ai.flag_review`).

### B. Admin Verification, Governance & Audit Logs (`backend/app/modules/admin/router.py`, prefix `/api/admin`, all `require_roles(["admin"])`)

5. **`get_audit_logs`** — `GET /api/admin/audit` (lines 20–26): Returns latest 150 immutable entries from `auditLogs` sorted by `at` desc (`{ "items": [...] }`).
6. **`get_admin_queue`** — `GET /api/admin/queue` (lines 29–71): Returns `{ "pendingVerifications", "pendingListings", "openComplaints", "metrics": { "totalUsers", "totalApplications", "totalAiFlags", "pendingAiFlags", "extractionPrecisionPct", "falsePositiveRatePct" } }` (precision & FP % derived from `confirmed` vs `dismissed` `aiFlags`). Collections: `profiles`, `listings`, `complaints`, `users`, `applications`, `aiFlags`.
7. **`list_admin_users`** — `GET /api/admin/users` (lines 74–86): Lists up to 100 users (excluding `passwordHash`). Collections: `users`.
8. **`update_admin_user`** — `PATCH /api/admin/users` (lines 89–119): Body `{ "id", "role"?, "status"?: "active|suspended", "verified"?: bool }`. Validates `role` against `VALID_ROLES`. Logs `admin.user_update`. Collections: `users`, `auditLogs`.
9. **`verify_profile`** — `PATCH /api/admin/verify/{id}` (lines 154–195): Body `{ "status": "verified|rejected|pending", "note"? }`. Updates `profiles` and syncs `users.verified`. Logs `admin.profile_verify`. Collections: `profiles`, `users`, `auditLogs`.

*(Also triggered automatically from Marketplace: `POST /api/listings` in `marketplace/router.py` inserts a `DUPLICATE_CHASSIS` record into `aiFlags` whenever a newly submitted listing matches an existing non-rejected `chassisNo`.)*

### How to Modify or Extend the API
- **Add new cross-check rules:** Add rule checks in `ai_cross_check()` (`backend/app/modules/ai/router.py:76–157`) and emit `{ code, severity, message }` entries into `flags`.
- **Adjust amount discrepancy threshold:** Change the `0.15` (15%) tolerance inside `ai_cross_check()`.
- **Important Considerations:** `extractionPrecisionPct` and `falsePositiveRatePct` in `get_admin_queue` rely on `reviewStatus` values `"confirmed"` and `"dismissed"`; do not rename those enum values without updating `admin/router.py`.

---

## C. Frontend Page Documentation

| Page / Component | Exact File Location | Purpose & Key UI Elements | Backend APIs Used |
| :--- | :--- | :--- | :--- |
| **AI Document & Discrepancy Review Portal** | `frontend/src/pages/ai-review.astro` | Browser Tesseract.js OCR uploader (`document-ocr-member-c.js`), manual text paste extractor, "Use in cross-check" prefill button, cross-check form, and admin Confirm/Dismiss review queue. | `POST /api/ai/extract`, `POST /api/ai/check`, `GET /api/ai/flags/all`, `PATCH /api/ai/flags/{id}` |
| **Admin Verification & AI Metrics** | `frontend/src/pages/admin-verify.astro` | KPI cards (Total Users, Applications, Pending AI Flags, AI Precision / False-Positive %) and pending seller/dealer/garage verification Approve/Reject queue. | `GET /api/admin/queue`, `PATCH /api/admin/verify/{id}` |
| **Admin Audit Log** | `frontend/src/pages/admin-audit.astro` | Read-only immutable audit trail table (Timestamp, Action, Actor Role, Target, Details JSON). | `GET /api/admin/audit` |
| **Admin User Governance** | `frontend/src/pages/admin-users.astro` | Inline role assignment dropdown (`buyer`, `seller`, `dealer`, `garage`, `mechanic`, `provider`, `admin`) and Suspend/Activate toggle. | `GET /api/admin/users`, `PATCH /api/admin/users` |
| **Admin Operations Hub** | `frontend/src/pages/admin-hub.astro` | Central multi-tab admin console aggregating B2B credit/orders, financing/loan/claim review queues, notification logs/templates, and links to `/admin-audit`. | `/api/garage-financing`, `/api/vehicle-loans`, `/api/insurance/claims`, `/api/notifications*`, `/api/b2b/*`, `/api/complaints` |

---

## D. Backend-Frontend Connection

```text
Frontend Page (ai-review.astro, admin-verify.astro, admin-audit.astro, admin-users.astro)
    │
    ▼
Alpine.js Controller + window.msApi (+ document-ocr-member-c.js for client OCR)
    │  POST /api/ai/extract  |  POST /api/ai/check  |  GET /api/ai/flags/all  |  PATCH /api/ai/flags/{id}
    │  GET /api/admin/queue  |  PATCH /api/admin/verify/{id}  |  GET /api/admin/audit
    ▼
FastAPI AI & Admin Routers (backend/app/modules/ai/router.py & admin/router.py)
    │  - document_parser.py: NFKC + Bengali digit normalization & regex extraction
    │  - Cross-check engine: NAME_MISMATCH, CHASSIS_MISMATCH, AMOUNT_DISCREPANCY, DUPLICATE_CHASSIS_LISTING
    │  - Human-in-the-loop review updates precision & false-positive metrics
    ▼
MongoDB Atlas (aiFlags, listings, profiles, users, auditLogs)
    │
    ▼
JSON Response ({ item / items } / { pendingVerifications, metrics })
    │
    ▼
Frontend UI Update (Flagged discrepancy cards, Confirm/Dismiss controls, AI Precision KPIs, and Audit Log table)
```
