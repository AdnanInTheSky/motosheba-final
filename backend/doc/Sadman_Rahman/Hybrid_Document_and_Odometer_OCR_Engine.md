# Hybrid Document & Odometer OCR Engine (API Feature)

## A. Feature Information

- **Feature Name:** Hybrid Document & Odometer OCR Engine (API Feature)
- **Responsible Member:** Sadman Rahman
- **Brief Description:** Combines privacy-preserving client-side Bangla+English (`ben+eng`) Tesseract.js + PDF.js OCR for BRTA vehicle documents (Registration Certificate, Tax Token, Fitness Certificate) with server-side NFKC/Bengali-digit regex extraction and discrepancy flagging, server-side Google Cloud Vision `TEXT_DETECTION` odometer reading (with local simulator fallback) for predictive vehicle health, and consent-gated short-lived TTL document upload signing.
- **Current Implementation Status:** **Fully Implemented** (browser OCR worker, self-hosted `.traineddata.gz` asset endpoint, server document parser, Google Cloud Vision odometer OCR + fallback, and TTL document signing are all operational).
  - *Minor Implementation Notes:*
    1. `POST /api/documents/sign` generates a simulated URL (`/uploads/signed/{token}/{file_name}`) rather than an S3/GCS pre-signed upload URL.
    2. `ai-review.astro` optionally reads `f.evidence?.[field]` and `f.disclaimer` if present, though `ai_extract` does not currently populate those optional keys on `aiFlags` documents (UI falls back gracefully).

---

## B. Backend API Documentation

### 1. Document OCR Text Extraction & Parsing (Shared with AI Cross-Check Portal)
- **API / Function Name:** `ai_extract`
- **HTTP Method:** `POST`
- **Full Route:** `/api/ai/extract`
- **Source File:** `backend/app/modules/ai/router.py` (lines 20–73)
- **Purpose & Functionality:** Parses raw OCR text from browser-scanned BRTA documents (`source: "tesseract_browser"`) or manually pasted text (`source: "manual_paste"`), normalizes Unicode/Bengali numerals (`০-৯ -> 0-9`), extracts structured fields, and generates `"For human review"` flags (`AMBIGUOUS_<field>`, `UNREADABLE_<field>`).
- **Request Body (JSON):**
  - *Mode A (Browser OCR):* `{ "documentType": "registration_certificate|tax_token|fitness_certificate", "ocrText": "<string <= 50,000 chars>", "consent": true, "documentId"?: "<str>" }`
  - *Mode B (Manual Paste):* `{ "documentText": "<string>", "documentId"?: "<str>" }`
- **Validation (`backend/app/modules/ai/document_parser.py`, lines 138–158):** Returns `400` for unsupported `documentType` or missing `consent: true`, `413` if `len(ocrText) > 50,000`, and `422` if no alphanumeric or Bengali characters (`\u0980-\u09FF`) are present.
- **Response Structure (`201 Created`):**
  ```json
  {
    "item": {
      "_id": "...", "documentId": "...", "ownerId": "...", "targetType": "document",
      "documentType": "registration_certificate", "source": "tesseract_browser",
      "extracted": { "registrationNo": "...", "chassisNo": "...", "ownerName": "...", "issueDate": "YYYY-MM-DD", "expiryDate": "YYYY-MM-DD" },
      "flags": [{ "code": "UNREADABLE_...", "severity": "medium", "message": "..." }],
      "reviewStatus": "pending"
    }
  }
  ```
- **Database Collections:** `aiFlags` (insert), `auditLogs` (`ai.extract`)
- **Auth & Authorization:** `Depends(require_auth)`.
- **Internal Dependencies:** `extract_scanned_document()`, `parse_vehicle_document()`, `normalize_ocr_text()` in `backend/app/modules/ai/document_parser.py` (lines 1–158).

### 2. Odometer OCR & Predictive Health Sync
- **API / Function Name:** `ocr_odometer`
- **HTTP Method:** `POST`
- **Full Route:** `/api/health/ocr-odometer`
- **Source File:** `backend/app/modules/vehicles/router.py` (lines 345–408)
- **Purpose & Functionality:** Extracts odometer reading (km) from a dashboard photo via Google Cloud Vision API (or local fallback), updates `vehicles.mileageKm` and `maintenanceBaselines.currentKm`, and recalculates predictive vehicle health.
- **Request Body (JSON):** `{ "vehicleId": "<oid>", "imageBase64"?: "data:image/jpeg;base64,...", "ocrTextHint"?: "<str>", "fileName"?: "<str>" }`
- **Response Structure (`200 OK`):**
  ```json
  {
    "ok": true, "provider": "google_cloud_vision",
    "detectedKm": 54320, "rawDetectedText": "...", "disclaimer": "...",
    "health": { "score": 84, "tasks": [], "recommendations": [] }
  }
  ```
- **Database Collections:** `vehicles` (read/update), `maintenanceBaselines` (upsert), `auditLogs` (`health.ocr_odometer`)
- **Auth & Authorization:** `Depends(require_auth)` (vehicle owner or `admin`).
- **External API Integration (`backend/app/integrations/google_vision.py`, lines 11–73):**
  - `scan_odometer_image()` sends `POST https://vision.googleapis.com/v1/images:annotate?key={GOOGLE_VISION_API_KEY}` with `TEXT_DETECTION`, strips data-URL prefix, and parses 4–6 digit integers (`1000–999999`) via `_extract_odometer_digits()`.
  - When `GOOGLE_VISION_API_KEY` is unset or the API fails, automatically falls back to `local_ocr_simulator` (extracts digits from `ocrTextHint`/`fileName` or increments `current_mileage_km + 420`).
- **Internal Dependencies:** `compute_vehicle_health()` (`backend/app/modules/vehicles/predictive.py`).

### 3. Consent-Gated Document Upload Signing
- **API / Function Name:** `sign_document_upload`
- **HTTP Method:** `POST`
- **Full Route:** `/api/documents/sign`
- **Source File:** `backend/app/modules/documents/router.py` (lines 20–69)
- **Purpose & Functionality:** Records explicit user consent for sensitive document upload and issues a short-lived signed upload reference stored with a MongoDB TTL expiry (`expireAfterSeconds: 0` on `documents.expiresAt`, `backend/app/core/database.py:90`).
- **Request Body (JSON):** `{ "consent": true, "fileName"?: "document.pdf", "docType"?: "supporting_document", "retentionDays"?: 14 (clamped 1–30), "applicationId"?: "...", "fileUrl"?: "..." }`
- **Response Structure (`201 Created`):**
  ```json
  { "document": {}, "signedUploadUrl": "/uploads/signed/<token>/<fileName>", "expiresAt": "ISO-8601", "notice": "..." }
  ```
- **Database Collections:** `documents` (TTL-indexed), `auditLogs` (`document.sign`)
- **Auth & Authorization:** `Depends(require_auth)`.

### How to Modify or Extend the API
- **Add new BRTA document patterns:** Update regex patterns and `SUPPORTED_DOCUMENT_TYPES` in `backend/app/modules/ai/document_parser.py`.
- **Replace simulated signed URLs:** Swap the placeholder URL generation in `documents/router.py` with boto3/GCS pre-signed PUT URLs while preserving the `documents` TTL record and `consent: true` check.
- **Important Considerations:** Raw vehicle document images/PDFs are processed strictly in the browser (`document-ocr-member-c.js`) for privacy; only OCR text is posted to `/api/ai/extract`. Do not remove the `50,000` char limit or `consent` check.

---

## C. Frontend Page Documentation

| Page / Script | Exact File Location | Purpose & Key UI Elements | Backend APIs Used |
| :--- | :--- | :--- | :--- |
| **Client OCR Engine** | `frontend/src/scripts/document-ocr-member-c.js` | Exports `scanVehicleDocument(file, reportProgress)`. Validates file magic bytes (`%PDF-`, JPEG, PNG), renders images/PDFs (max 5 pages, 2800px edge) via `pdfjs-dist`, runs `tesseract.js` (`createWorker('ben+eng', OEM.LSTM_ONLY, { langPath: '/ocr-assets-member-c' })`), and terminates workers in `finally`. | Local Astro asset route `/ocr-assets-member-c/{lang}.traineddata.gz` |
| **Tesseract Language Asset Endpoint** | `frontend/src/pages/ocr-assets-member-c/[member_c_language].traineddata.gz.js` | Serves `@tesseract.js-data/ben` and `@tesseract.js-data/eng` (`4.0.0_best_int`) with `Content-Type: application/gzip`. | Self-hosted Astro static/server route |
| **AI Document Review & OCR Scanner** | `frontend/src/pages/ai-review.astro` | File upload scanner (3 MB client limit + consent checkbox calling `window.msScanVehicleDocument`), manual text paste extractor, cross-document check, and admin flag review queue. | `POST /api/ai/extract`, `POST /api/ai/check`, `GET /api/ai/flags/all`, `PATCH /api/ai/flags/{id}` |
| **Vehicle Health Dashboard (Odometer OCR)** | `frontend/src/pages/health-dashboard.astro` | Odometer OCR card reads uploaded dashboard photo via `FileReader.readAsDataURL`, submits `{ vehicleId, imageBase64, fileName, ocrTextHint }`, and refreshes health score & baseline. | `POST /api/health/ocr-odometer`, `GET/POST /api/health/dashboard` |
| **Finance Application (Document Signing)** | `frontend/src/pages/finance-apply.astro` | Consent-gated supporting document panel requesting short-lived (`retentionDays: 7`) signed upload references. | `POST /api/documents/sign` |

---

## D. Backend-Frontend Connection

```text
Branch 1 — Client-Side Document OCR (BRTA Docs):
Frontend Page (ai-review.astro)
    │
    ▼
Client OCR Script (frontend/src/scripts/document-ocr-member-c.js)
    │  - Magic-byte check -> PDF.js / Canvas render -> Tesseract.js (ben+eng from /ocr-assets-member-c/*.traineddata.gz)
    │  - POST /api/ai/extract ({ documentType, ocrText, consent: true }) via window.msApi
    ▼
FastAPI AI Router (backend/app/modules/ai/router.py) -> document_parser.py
    │  - NFKC + Bengali digit normalization, regex field extraction, AMBIGUOUS/UNREADABLE flags
    ▼
MongoDB Atlas (aiFlags, auditLogs) -> JSON { item } -> UI renders extracted fields & flags

Branch 2 — Server-Side Odometer OCR (Dashboard Photo):
Frontend Page (health-dashboard.astro)
    │  FileReader.readAsDataURL -> POST /api/health/ocr-odometer ({ vehicleId, imageBase64, ocrTextHint })
    ▼
FastAPI Vehicles Router (backend/app/modules/vehicles/router.py -> ocr_odometer)
    │
    ▼
Google Cloud Vision API (backend/app/integrations/google_vision.py) [or local_ocr_simulator fallback]
    │  - Extracts 4–6 digit km reading -> updates vehicles & maintenanceBaselines -> compute_vehicle_health()
    ▼
MongoDB Atlas (vehicles, maintenanceBaselines, auditLogs) -> JSON { detectedKm, health } -> UI updates Health Score
```
