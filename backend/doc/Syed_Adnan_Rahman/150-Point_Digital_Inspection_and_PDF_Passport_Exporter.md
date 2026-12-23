# 150-Point Digital Inspection & PDF Passport Exporter

## A. Feature Information

- **Feature Name:** 150-Point Digital Inspection & PDF Passport Exporter
- **Responsible Member:** Syed Adnan Rahman
- **Brief Description:** Implements MotoSheba's standardized 150-point digital vehicle inspection system across 12 automotive categories (`EXT`, `INT`, `ENG`, `TRN`, `BRK`, `SUS`, `ELC`, `TIR`, `SAF`, `DOC`, `CHS`, `CLX`) alongside legacy 0–100 condition reports. Supports draft editing, immutable submission locking, PII-redacted integrated vehicle history compilation, versioned report snapshots (`MSR-YYYY-XXXXXXXX`), side-by-side historical inspection comparison, and A4 PDF report generation via ReportLab.
- **Current Implementation Status:** **Partially Implemented** — All 10 backend endpoints, the 150-point template, locking logic, history compiler, comparison engine, and ReportLab PDF exporter are **fully implemented**, **but frontend pages have field-name mismatches** with `template_150.py`:
  1. **Summary keys:** `compute_inspection_summary()` returns `passedCount`, `minorIssueCount`, `majorIssueCount`, `notApplicableCount`, `notInspectedCount`, `categoryBreakdown[{ code, name, total, passed, minor, major, na, notInspected }]`, `criticalFindings[{ itemId, categoryName, label, status, notes }]`, whereas `digital-inspection.astro`, `listing.astro`, and `vehicle-passport.astro` read `passedPoints`, `minorIssues`, `majorIssues`, `notInspectedPoints`, `categoryKey`, `category`, `minorIssue`, `majorIssue`, `notApplicable`, `completionPct`, `code`, `name`.
  2. **Checklist item keys:** `create_initial_responses()` returns `{ itemId, categoryCode, categoryName, label, isCritical, status, notes, imageUrl }`, whereas `digital-inspection.astro` filters/renders using `r.categoryKey`, `r.category`, `r.code`, `r.name` (defaulting `activeCategoryKey: 'exterior_body_paint'`).
  3. **History keys:** `compile_vehicle_history()` returns `serviceRecords`, `legacyInspections`, `previousDigitalInspections`, `bookingsCount`, `documentFlags`, `brtaExpiries`, whereas `digital-inspection.astro` reads `garageServiceHistory`, `documentVerificationMilestones`, `previousInspections`, `mileageHistory`.
  4. **Comparison keys:** `compare_inspections()` returns `olderInspectionId`, `newerInspectionId`, `changedItemsCount`, `changes[{ itemId, categoryName, label, previousStatus, currentStatus }]`, whereas `digital-inspection.astro` expects `comparison.older.referenceCode`, `comparison.newer.referenceCode`, `comparison.totalChangedItems`, `ch.name`, `ch.category`.

---

## B. Backend API Documentation

All endpoints reside in `backend/app/modules/inspections/router.py`, supported by `template_150.py` and `pdf_export.py`.

### 1. Legacy 0–100 Inspections
- `GET /api/inspections` — `list_legacy_inspections` (lines 31–44, public): Query `vehicleId?`. Lists up to 50 docs from `vehicleInspections` sorted by `inspectionDate` desc.
- `POST /api/inspections` — `create_legacy_inspection` (lines 47–84, `201 Created`, `require_roles(["admin", "garage"])`): Body `{ vehicleId (req), score (0–100, default 80), summary, checklistItems }`. Reads `vehicles`, inserts `vehicleInspections`, logs `inspection.create`.

### 2. Get 150-Point Template
- **API / Function Name:** `get_digital_template`
- **HTTP Method / Route:** `GET /api/digital-inspections/template` (lines 87–97, public)
- **Purpose:** Lazily seeds and returns the `2026.1-BD-150` template (12 categories, 150 items, allowed statuses) from `inspectionTemplates`.

### 3. List Digital Inspections
- **API / Function Name:** `list_digital_inspections`
- **HTTP Method / Route:** `GET /api/digital-inspections` (lines 100–139, `get_optional_user`)
- **Query Params:** `vehicleId`, `mine` (`"true"`), `status` (`draft | submitted`).
- **Access Rules:** With `vehicleId`, allowed for `admin`, `garage`, vehicle owner, or public when `vehicle.publicPassportEnabled == true` (restricted to `status="submitted"`). Without `vehicleId`, requires auth. Excludes the 150-item `responses` array for payload efficiency.
- **Collections:** `vehicles`, `digitalInspections`.

### 4. Create 150-Point Digital Inspection
- **API / Function Name:** `create_digital_inspection`
- **HTTP Method / Route:** `POST /api/digital-inspections` (`201 Created`, lines 142–203, `require_roles(["garage", "admin"])`)
- **Request Body (JSON):** `vehicleId` (req), `responses` (optional partial overrides merged over 150 `"Not Inspected"` defaults), `mileageKm`, `submit` (bool), `inspectorName`, `inspectorOrganization`, `inspectionDate`, `notes`, `vehicleImageUrl`, `supportingImages` (max 10, validated via `validate_image_ref`: data URI jpeg/png/webp `<= 350KB` or `/images/` / `http(s)://` `<= 500` chars).
- **Logic:** Generates `referenceCode` (`MS-INSP-YYYY-XXXXXX`), computes `summary`, inserts into `digitalInspections`, updates `vehicles.mileageKm` if higher, logs `digital_inspection.create`.
- **Collections:** `vehicles`, `profiles`, `digitalInspections`, `auditLogs`.

### 5. Get Single Digital Inspection (With Compiled History & Reports)
- **API / Function Name:** `get_digital_inspection`
- **HTTP Method / Route:** `GET /api/digital-inspections/{id}` (lines 335–373, `get_optional_user`)
- **Response (`200 OK`):** `{ "inspection": {...with all 150 responses}, "vehicle": {...}, "history": {...}, "reports": [...] }` (owner PII included only for `admin` or vehicle owner).
- **Collections:** `digitalInspections`, `vehicles`, `inspectionReports`, `serviceRecords`, `vehicleInspections`, `bookings`, `aiFlags`.

### 6. Update / Submit & Lock Digital Inspection
- **API / Function Name:** `update_digital_inspection`
- **HTTP Method / Route:** `PATCH /api/digital-inspections/{id}` (lines 376–436, `require_roles(["garage", "admin"])`)
- **Purpose:** Updates a `draft` inspection's responses, mileage, notes, or images, or locks it permanently by setting `submit: true` / `status: "submitted"`. Enforces `insp.status != "submitted"` and `admin` or `insp.inspectorId == user.id`.
- **Collections:** `digitalInspections`, `vehicles`, `auditLogs` (`digital_inspection.update`).

### 7. Compare Inspections & Generate Versioned Report Snapshots
- `GET /api/digital-inspections/reports` — `get_digital_reports` (lines 206–235, `get_optional_user`): With `compareIds=id1,id2`, returns `{ "comparison": {...} }`; otherwise lists snapshots from `inspectionReports` filtered by `vehicleId`/`inspectionId`.
- `POST /api/digital-inspections/reports` — `create_digital_report` (lines 238–274, `201 Created`, `require_auth`): Body `{ "inspectionId": "<oid>" }`. Creates versioned snapshot (`MSR-YYYY-XXXXXXXX`) in `inspectionReports` and returns `{ "report": {...}, "downloadUrl": "/api/digital-inspections/export-pdf?reportId=..." }`.

### 8. Export A4 PDF Inspection & Vehicle History Passport
- **API / Function Name:** `export_digital_inspection_pdf`
- **HTTP Method / Route:** `GET /api/digital-inspections/export-pdf` (lines 277–332, `get_optional_user`)
- **Query Params:** `reportId` OR `inspectionId` (one required).
- **Response (`200 OK`):** Binary `application/pdf` (`Content-Disposition: attachment; filename="MotoSheba-Inspection-<id>.pdf"`).
- **Access & Privacy:** Allowed for `admin`, `garage`, vehicle owner, or public when `vehicle.publicPassportEnabled && insp.status == "submitted"`. Owner PII redacted for non-owners.
- **PDF Generator (`backend/app/modules/inspections/pdf_export.py`, lines 15–182):** Uses **ReportLab** (`SimpleDocTemplate`, `Table`, `Paragraph`, A4) via `generate_inspection_pdf_bytes()` to render report header/metadata, vehicle table, KPI strip, 12-category breakdown, up to 30 critical/major findings, full 150-point checklist table, integrated vehicle history summary, and `REPORT_DISCLAIMER`.

### How to Modify or Extend the API
- **Align frontend/backend schema:** Either update `digital-inspection.astro`, `listing.astro`, and `vehicle-passport.astro` to read `template_150.py` keys (`passedCount`, `minorIssueCount`, `majorIssueCount`, `categoryCode`, `categoryName`, `itemId`, `label`), or add matching aliases in `template_150.py`.
- **Customize PDF layout:** Edit `generate_inspection_pdf_bytes()` in `backend/app/modules/inspections/pdf_export.py`.
- **Important Considerations:** Submitted inspections are immutable (`status == "submitted"`). Never expose owner phone/email/NID in `export-pdf` or `get_digital_inspection` for public passport callers.

---

## C. Frontend Page Documentation

| Page / Component | Exact File Location | Purpose & Key UI Elements | Backend APIs Used |
| :--- | :--- | :--- | :--- |
| **150-Point Digital Inspection Workspace** | `frontend/src/pages/digital-inspection.astro` | 5-view Alpine workspace: Inspections List, Create Draft (Garage/Admin), 150-Point Checklist Editor, Report Preview & PDF Export, and Historical Comparison. | `GET/POST /api/digital-inspections`, `GET/PATCH /api/digital-inspections/{id}`, `GET/POST /api/digital-inspections/reports`, `GET /api/vehicles?all=true`, `<a href="/api/digital-inspections/export-pdf?...">` |
| **Legacy Condition Inspection Reports** | `frontend/src/pages/inspection-report.astro` | Legacy 0–100 score report creation (Admin/Garage) and public report list, linking to `/digital-inspection`. | `GET/POST /api/inspections`, `GET /api/vehicles?all=true` |
| **Vehicle Listing Detail (Inspection Card)** | `frontend/src/pages/listing.astro` | Displays linked `digitalInspection` summary card with direct PDF download link. | `GET /api/listings/{id}`, `GET /api/digital-inspections/export-pdf?inspectionId=...` |
| **Vehicle Digital Passport (Inspection Card)** | `frontend/src/pages/vehicle-passport.astro` | Displays submitted `digitalInspections` in public passport mode with direct PDF download links. | `GET /api/vehicles/public-passport?id=...`, `GET /api/digital-inspections/export-pdf?inspectionId=...` |

---

## D. Backend-Frontend Connection

```text
Frontend Page (digital-inspection.astro, inspection-report.astro, listing.astro, vehicle-passport.astro)
    │
    ▼
Alpine.js Controller + window.msApi (or direct <a target="_blank"> PDF link)
    │  GET/POST/PATCH /api/digital-inspections*  |  GET /api/digital-inspections/export-pdf?inspectionId=...
    ▼
FastAPI Inspections Router (backend/app/modules/inspections/router.py)
    │  - template_150.py: 150-pt schema, summary scoring, history compilation (PII redaction), comparison
    │  - pdf_export.py: ReportLab A4 PDF binary renderer
    ▼
MongoDB Atlas (inspectionTemplates, digitalInspections, inspectionReports, vehicleInspections, vehicles, serviceRecords, bookings, aiFlags, auditLogs)
    │
    ▼
JSON Response ({ inspection, vehicle, history, reports } / { comparison }) OR Binary application/pdf stream
    │
    ▼
Frontend UI Update (Checklist editor, report preview, comparison diff table, or browser PDF download)
```
