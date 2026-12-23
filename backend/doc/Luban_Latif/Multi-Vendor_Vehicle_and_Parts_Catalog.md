# Multi-Vendor Vehicle & Parts Catalog

## A. Feature Information

- **Feature Name:** Multi-Vendor Vehicle & Parts Catalog
- **Responsible Member:** Luban Latif
- **Brief Description:** Provides the multi-vendor vehicle marketplace and community used-parts bidding catalog. Sellers and dealers can publish, manage, and mark vehicles sold; buyers can search, filter, compare up to 3 vehicles side-by-side, send inquiries, and create reservations with status timelines; admins moderate pending/flagged listings; and any authenticated user can list or bid on used automotive parts.
- **Current Implementation Status:** **Fully Implemented** (backend CRUD, duplicate-chassis flagging, moderation, inquiries, reservations, comparison, and used-parts bidding are live against MongoDB, along with 12 connected Astro frontend pages).
  - *Known Minor UI/Backend Mismatches:*
    1. `PATCH /api/parts` (`action: "accept_bid"`) sets `status: "sold"` (`backend/app/modules/marketplace/router.py`), whereas `frontend/src/pages/used-parts.astro` checks `part.status === 'accepted'` to show the "Bid Accepted" badge and PayStation checkout link.
    2. `POST /api/reservations` sets `depositPaid: False`, whereas `frontend/src/pages/reservations.astro` checks `r.paymentStatus !== 'paid'` / `r.paymentStatus === 'paid'`.

---

## B. Backend API Documentation

All marketplace routes are registered directly on `app` from `backend/app/modules/marketplace/router.py` (no module prefix; full paths declared per route), and moderation routes are registered from `backend/app/modules/admin/router.py` (prefix `/api/admin`).

### 1. List Vehicle Listings
- **API / Function Name:** `list_listings`
- **HTTP Method:** `GET`
- **Full Route:** `/api/listings`
- **Source File:** `backend/app/modules/marketplace/router.py` (lines 21–97)
- **Purpose & Functionality:** Queries vehicle listings with search, multi-attribute filtering, sorting, and pagination. Public callers only see `status: "approved"` listings; `mine=true` returns the authenticated seller/dealer/admin's own listings; `includeAll=true` or custom `status` is honored only for `admin`.
- **Request Parameters (Query):**
  - `mine` (`str | None`), `sellerId` (`str | None`), `includeAll` (`str | None`), `status` (`str | None`)
  - `make` (`str | None`, case-insensitive regex), `condition` (`str | None`), `bodyType` (`str | None`), `city` (`str | None`, case-insensitive regex)
  - `minPrice` (`float | None`), `maxPrice` (`float | None`)
  - `search` (`str | None`, regex across `title`, `make`, `model`, `city`, `description`)
  - `page` (`int`, default `1`, clamped `1–500`), `limit` (`int`, default `12`, clamped `1–60`)
  - `sort` (`str | None`: `newest`, `price_asc`, `price_desc`, `year_desc`)
- **Response Structure (`200 OK`):**
  ```json
  { "items": [ { "_id": "...", "title": "...", "make": "...", "model": "...", "price": 0, "status": "approved" } ], "total": 42, "page": 1, "pages": 4 }
  ```
- **Database Collections:** `listings` (read)
- **Auth & Authorization:** `Depends(get_optional_user)`. Passing `mine=true` requires role in `["seller", "dealer", "admin"]` (else `403`).
- **Internal / External Dependencies:** `serialize_doc` (`app/core/serializers.py`). No external APIs.

### 2. Create Vehicle Listing
- **API / Function Name:** `create_listing`
- **HTTP Method:** `POST`
- **Full Route:** `/api/listings`
- **Source File:** `backend/app/modules/marketplace/router.py` (lines 100–182)
- **Purpose & Functionality:** Creates a new vehicle listing. Automatically checks `listings` for duplicate `chassisNo` (`status != "rejected"`): if a duplicate exists, sets `status: "flagged"` and inserts a `DUPLICATE_CHASSIS` record into `aiFlags` (`targetType: "listing_duplicate_chassis"`). Otherwise sets `status: "approved"` for admins and `"pending_review"` for sellers/dealers.
- **Request Body (JSON):**
  - Required: `title` (`str`), `make` (`str`), `model` (`str`), `price` (`float`, clamped `50,000–500,000,000`)
  - Optional: `year` (`int`, default `2020`, `1985–2030`), `condition` (default `"reconditioned"`), `bodyType` (default `"Sedan"`), `fuelType` (default `"Hybrid"`), `transmission` (default `"Automatic"`), `engineCc` (default `1500`, `50–8000`), `mileageKm` (default `0`, `0–1,500,000`), `city` (default `"Dhaka"`), `chassisNo` (auto-generated `MS-CHS-<hex>` if omitted), `imageUrl` (default `"/images/car-sedan.jpg"`), `description` (`str`)
- **Response Structure (`201 Created`):**
  ```json
  { "item": { "_id": "...", "status": "pending_review", "chassisNo": "..." }, "duplicateFlagged": false }
  ```
- **Database Collections:** `listings` (read/insert), `aiFlags` (insert on duplicate), `auditLogs` (insert)
- **Auth & Authorization:** `Depends(require_roles(["seller", "dealer", "admin"]))`
- **Internal / External Dependencies:** `write_audit_log` (`action="listing.create"`). Shared integration with the AI Discrepancy Portal via `aiFlags`.

### 3. Get Single Vehicle Listing
- **API / Function Name:** `get_listing`
- **HTTP Method:** `GET`
- **Full Route:** `/api/listings/{id}`
- **Source File:** `backend/app/modules/marketplace/router.py` (lines 185–218)
- **Purpose & Functionality:** Returns full listing details, seller profile (`profiles`), and—if `chassisNo` matches a `vehicles` document with `publicPassportEnabled: True`—attaches `passportId` and the latest submitted `digitalInspections` summary (excluding raw `responses`).
- **Request Parameters (Path):** `id` (`str`, MongoDB ObjectId)
- **Response Structure (`200 OK`):**
  ```json
  { "item": {}, "sellerProfile": {}, "passportId": "..." | null, "digitalInspection": {} | null }
  ```
- **Database Collections:** `listings`, `profiles`, `vehicles`, `digitalInspections`
- **Auth & Authorization:** Public.

### 4. Update Vehicle Listing
- **API / Function Name:** `update_listing`
- **HTTP Method:** `PATCH`
- **Full Route:** `/api/listings/{id}`
- **Source File:** `backend/app/modules/marketplace/router.py` (lines 221–266)
- **Purpose & Functionality:** Updates editable listing fields (`title`, `price`, `description`, `city`, `mileageKm`, `status`). Non-admins requesting `status: "approved"` are downgraded to `"pending_review"`.
- **Request Parameters / Body:** Path `id`; JSON body with optional `title`, `price`, `description`, `city`, `mileageKm`, `status`.
- **Response Structure (`200 OK`):** `{ "item": { ... } }`
- **Database Collections:** `listings` (read/update), `auditLogs` (`listing.update`)
- **Auth & Authorization:** `Depends(require_roles(["seller", "dealer", "admin"]))` + ownership check (`item.sellerId == user.id` or `admin`).

### 5. Compare Listings
- **API / Function Name:** `compare_listings`
- **HTTP Method:** `GET`
- **Full Route:** `/api/compare`
- **Source File:** `backend/app/modules/marketplace/router.py` (lines 269–284)
- **Purpose & Functionality:** Fetches up to 3 listings by comma-separated `ids` for side-by-side comparison. If `ids` is omitted, returns the 3 newest approved listings.
- **Request Parameters (Query):** `ids` (`str | None`, comma-separated ObjectIds, max 3)
- **Response Structure (`200 OK`):** `{ "items": [ ... ] }`
- **Database Collections:** `listings`
- **Auth & Authorization:** Public.

### 6. Inquiries (List, Create, Reply/Update)
- **Endpoints (`backend/app/modules/marketplace/router.py`):**
  - `GET /api/inquiries` — `list_inquiries` (lines 287–294): Lists up to 100 inquiries scoped to `buyerId` or `sellerId` (all for `admin`). Returns `{ "items": [...] }`.
  - `POST /api/inquiries` — `create_inquiry` (lines 297–335, `201 Created`): Body `{ "listingId": "<oid>", "message": "<max 1000 chars>" }`. Looks up listing and inserts inquiry. Logs `inquiry.create`. Returns `{ "item": {...} }`.
  - `PATCH /api/inquiries` — `update_inquiry` (lines 338–360): Body `{ "id": "<oid>", "reply"?: "...", "status"?: "open|replied|closed" }`. Providing `reply` automatically sets `status: "replied"`. Returns `{ "ok": true }`.
- **Database Collections:** `inquiries`, `listings`, `auditLogs`
- **Auth & Authorization:** `Depends(require_roles(["buyer", "seller", "dealer", "admin"]))`; `PATCH` enforces participant or `admin` ownership.

### 7. Reservations (List, Create, Transition Status)
- **Endpoints (`backend/app/modules/marketplace/router.py`):**
  - `GET /api/reservations` — `list_reservations` (lines 363–370): Lists up to 100 reservations scoped to `buyerId` or `sellerId` (all for `admin`). Returns `{ "items": [...] }`.
  - `POST /api/reservations` — `create_reservation` (lines 373–411, `201 Created`): Body `{ "listingId": "<oid>", "preferredDate"?: "...", "notes"?: "<max 500 chars>" }`. Initializes `status: "requested"`, `depositPaid: false`, and `timeline: [{ status, note, at, by }]`. Logs `reservation.create`. Returns `{ "item": {...} }`.
  - `PATCH /api/reservations/{id}` — `update_reservation` (lines 414–452): Path `id`; Body `{ "status": "requested|confirmed|inspection_scheduled|completed|cancelled", "note"?: "..." }`. Appends transition to `timeline`. Logs `reservation.update`. Returns `{ "item": {...} }`.
- **Database Collections:** `reservations`, `listings`, `auditLogs`
- **Auth & Authorization:** `Depends(require_roles(["buyer", "seller", "dealer", "admin"]))`; `PATCH` enforces participant or `admin`.

### 8. Community Used Parts Catalog & Bidding
- **Endpoints (`backend/app/modules/marketplace/router.py`):**
  - `GET /api/parts` — `list_parts` (lines 455–467, public): Query `category`, `search` (regex on `title`, `compatibleModels`, `description`). Returns `{ "items": [...] }` (max 60).
  - `POST /api/parts` — `create_part` (lines 470–510, `201 Created`, `require_auth`): Body `{ "title", "askingPrice" (100–10,000,000), "category"?, "compatibleModels"?, "conditionGrade"?, "city"?, "description"? }`. Initializes `status: "open"`, `highestBid: 0`, `bids: []`. Logs `used_part.create`.
  - `PATCH /api/parts` — `update_part` (lines 513–573, `require_auth`): Body `{ "id": "<oid>", "action": "bid" | "accept_bid", "amount"?: number }`. `"bid"` requires `amount >= max(highestBid + 100, 100)`; `"accept_bid"` requires `part.sellerId == user.id` or `admin` and sets `status: "sold"`. Logs `used_part.bid` / `used_part.accept_bid`.
- **Database Collections:** `usedParts`, `auditLogs`

### 9. Admin Listing Moderation (Shared with Admin Module)
- **Endpoints (`backend/app/modules/admin/router.py`):**
  - `GET /api/admin/queue` — `get_admin_queue` (lines 29–70, `require_roles(["admin"])`): Returns `{ pendingVerifications, pendingListings, openComplaints, metrics }`, where `pendingListings` includes listings with `status` in `["pending_review", "flagged"]`.
  - `PATCH /api/admin/listings/{id}` — `moderate_listing` (lines 121–155, `require_roles(["admin"])`): Body `{ "status": "approved|rejected|flagged|pending_review", "note"?: "..." }`. Updates listing status and logs `admin.listing_moderate`.
- **Database Collections:** `listings`, `profiles`, `complaints`, `users`, `applications`, `aiFlags`, `auditLogs`

### How to Modify or Extend the API
- **Add new vehicle filter/attribute:** Add the field in `create_listing` and `update_listing`, add query parameter handling in `list_listings`, and add an index in `backend/app/core/database.py` (`ensure_indexes`) if queried frequently.
- **Align status fields with frontend:** Either update `update_part` (`accept_bid`) to set `status: "accepted"` until PayStation settlement, or update `used-parts.astro` to check `sold`. Similarly, standardize `depositPaid` vs `paymentStatus` on `reservations` (and confirm `payments/router.py` post-settlement hook updates the matching field).
- **Important Considerations:**
  - `create_listing` writes to `aiFlags` on duplicate chassis numbers — changing `chassisNo` normalization or `aiFlags` schema affects Tasnima's AI Discrepancy Portal.
  - `GET /api/listings` is shared by the Financing & Insurance Matcher (`matcher.astro`) and homepage (`index.astro`); avoid breaking the `{ items, total, page, pages }` contract.

---

## C. Frontend Page Documentation

All pages use Astro + Alpine.js and connect via `window.msApi` (`frontend/public/js/api.js`), which sends `credentials: 'same-origin'` cookies and JSON bodies to `/api/*` (proxied to FastAPI in `frontend/astro.config.mjs`).

| Page / Component | Exact File Location | Purpose & Key UI Elements | Backend APIs Used |
| :--- | :--- | :--- | :--- |
| **Home / Discovery Landing** | `frontend/src/pages/index.astro` | Hero search bar (redirects to `/listings?search=...`), 4 platform pillar cards, featured 6-vehicle grid (`homePage()`). | `GET /api/listings?limit=6` |
| **Vehicle Marketplace** | `frontend/src/pages/listings.astro` | Debounced search, condition/bodyType/maxPrice/sort filters, pagination (`limit=9`), 3-vehicle compare tray (`listingsPage()`). | `GET /api/listings` |
| **Vehicle Detail** | `frontend/src/pages/listing.astro` | Full vehicle specs, seller verification badge, Digital Passport link, 150-point inspection summary & PDF export link, matcher/loan/insurance/booking links, inline Reservation & Inquiry forms (`listingDetail()`). | `GET /api/listings/{id}`, `POST /api/reservations`, `POST /api/inquiries`, `GET /api/digital-inspections/export-pdf` |
| **My Listings (Seller/Dealer)** | `frontend/src/pages/my-listings.astro` | Create listing form with duplicate-chassis warning banner, seller's listing table, "Mark Sold" action (`myListings()`). | `GET /api/listings?mine=true`, `POST /api/listings`, `PATCH /api/listings/{id}` |
| **Side-by-Side Compare** | `frontend/src/pages/compare.astro` | 3-column comparison table of vehicle specs and prices (`comparePage()`). | `GET /api/compare?ids=...` |
| **Buyer/Seller Inquiries** | `frontend/src/pages/inquiries.astro` | Message thread list and inline reply form (`inquiriesPage()`). | `GET /api/inquiries`, `PATCH /api/inquiries` |
| **Reservations Tracker** | `frontend/src/pages/reservations.astro` | Reservation cards with status timeline, PayStation deposit checkout link (`/payments?purpose=reservation_deposit...`), and status transition buttons (`reservationsPage()`). | `GET /api/reservations`, `PATCH /api/reservations/{id}` |
| **Used Parts Marketplace** | `frontend/src/pages/used-parts.astro` | Searchable community parts grid, collapsible "List a Part" form, bid submission input, seller "Accept Bid" button, PayStation checkout link (`partsMarket()`). | `GET /api/parts`, `POST /api/parts`, `PATCH /api/parts` |
| **Dealer Storefront** | `frontend/src/pages/storefront.astro` | Dealer KPI summary aggregating profile, own listings, inquiries, and reservations in parallel (`dealerOverview()`). | `GET /api/auth/me`, `GET /api/listings?mine=true`, `GET /api/inquiries`, `GET /api/reservations` |
| **Dealer Inventory** | `frontend/src/pages/inventory.astro` | Table view of the authenticated dealer's own listings. | `GET /api/listings?mine=true` |
| **Dealer Leads** | `frontend/src/pages/leads.astro` | Table view of incoming buyer inquiries for the dealer. | `GET /api/inquiries` |
| **Admin Moderation** | `frontend/src/pages/admin-moderation.astro` | Pending/flagged listing queue with Approve, Flag, and Reject actions (`adminMod()`). | `GET /api/admin/queue`, `PATCH /api/admin/listings/{id}` |

### How to Modify Frontend Integration
- Add new filter inputs in `listings.astro`'s `filters` Alpine state and append them to `URLSearchParams` before calling `window.msApi.get('/api/listings?' + qs)`.
- When fixing the `used-parts.astro` or `reservations.astro` status badges, align the Alpine `x-show` conditions with the exact JSON fields returned by `marketplace/router.py` (`status === 'sold'` / `depositPaid`).

---

## D. Backend-Frontend Connection

```text
Frontend Page (e.g., listings.astro, listing.astro, my-listings.astro, used-parts.astro, admin-moderation.astro)
    │
    ▼
Alpine.js Page Controller + window.msApi (frontend/public/js/api.js)
    │  fetch('/api/listings' | '/api/inquiries' | '/api/reservations' | '/api/parts' | '/api/admin/listings/{id}')
    │  (Astro Vite dev proxy -> FASTAPI_URL; cookies sent via credentials: 'same-origin')
    ▼
FastAPI Routers (backend/app/modules/marketplace/router.py & admin/router.py)
    │  Dependencies: get_optional_user / require_auth / require_roles(...)
    ▼
Business Logic
    │  - Price/year/mileage clamping & regex filtering
    │  - Duplicate chassisNo detection -> inserts DUPLICATE_CHASSIS into aiFlags
    │  - Listing detail enrichment with profiles, vehicles (publicPassport), digitalInspections
    │  - Reservation timeline transitions & used-part bid increment validation (+100 BDT min)
    ▼
MongoDB Atlas (listings, inquiries, reservations, usedParts, profiles, vehicles, digitalInspections, aiFlags, auditLogs)
    │
    ▼
JSON Response ({ item / items, total, page, pages, duplicateFlagged })
    │
    ▼
Frontend UI Update (Alpine.js reactive state updates grids, comparison tables, timelines, and alert banners)
```
