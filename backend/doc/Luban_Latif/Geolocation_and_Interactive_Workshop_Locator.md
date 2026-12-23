# Geolocation & Interactive Workshop Locator (API Feature)

## A. Feature Information

- **Feature Name:** Geolocation & Interactive Workshop Locator (API Feature)
- **Responsible Member:** Luban Latif
- **Brief Description:** Enables vehicle owners to discover nearby verified workshops using browser GPS coordinates or area/city search, view distance in kilometers, check real-time open service slots for today, inspect workshops on an interactive map, and launch Google Maps turn-by-turn driving directions. Supports dual-mode geolocation via Google Maps Platform Geocoding API with an automatic local Bangladesh gazetteer and Leaflet.js/OpenStreetMap fallback.
- **Current Implementation Status:** **Fully Implemented** (backend geolocation engine, Google Maps integration, local BD gazetteer fallback, live slot availability calculation, interactive Leaflet map UI, and workshop detail page are all live).
  - *Minor Implementation Notes:*
    1. `garages.astro` always renders map tiles via Leaflet.js + OpenStreetMap (`L.tileLayer('https://{s}.tile.openstreetmap.org/...')`), even when `GOOGLE_MAPS_API_KEY` is configured; the live Google Maps key is used server-side for geocoding unknown queries and reflected in the `mapsConfig.mode` badge.
    2. `garages.astro` displays `(g.bayCount || 2) + ' service bays'`, whereas `garage_locator` computes `total_bays` internally for `openSlotsToday` without returning `bayCount` in the JSON item (so cards always show the fallback `2`).

---

## B. Backend API Documentation

Workshop locator routes are defined in `backend/app/modules/garages/router.py`, backed by `backend/app/integrations/google_maps.py`.

### 1. Interactive Workshop Locator
- **API / Function Name:** `garage_locator`
- **HTTP Method:** `GET`
- **Full Route:** `/api/garages/locator`
- **Source File:** `backend/app/modules/garages/router.py` (lines 138–219)
- **Purpose & Functionality:** Resolves the user's origin coordinates (browser `lat`/`lng` -> `geocode_location(q)` -> `geocode_location(city)`), filters garages by city, verification status, and service name, computes Haversine distance (`distanceKm`), filters by `radiusKm`, calculates `openSlotsToday = max(0, total_bays * 8 - booked_today)` using `serviceBays` and today's `appointments` (`status in ["pending", "confirmed"]`), builds Google Maps Directions URLs, and sorts results by distance (if origin exists) or by verified status and rating.
- **Request Parameters (Query):**
  - `lat` (`float | None`), `lng` (`float | None`) — GPS coordinates
  - `q` (`str | None`) — free-text area/address query (geocoded)
  - `city` (`str | None`) — city filter (case-insensitive regex)
  - `verifiedOnly` (`str | None`) — `"true"` to show only certified garages
  - `service` (`str | None`) — regex matched against `services.name`
  - `radiusKm` (`float | None`) — max distance radius filter
- **Response Structure (`200 OK`):**
  ```json
  {
    "mapsConfig": { "apiKey": "...", "hasLiveKey": false, "mode": "openstreetmap_leaflet_fallback" },
    "origin": { "lat": 23.8103, "lng": 90.4125, "source": "local_bd_gazetteer" },
    "total": 5,
    "items": [
      {
        "_id": "...", "name": "...", "city": "Dhaka", "verified": true, "rating": 4.8,
        "location": { "lat": 23.79, "lng": 90.41, "area": "Gulshan" },
        "distanceKm": 2.34, "openSlotsToday": 18,
        "directionsUrl": "https://www.google.com/maps/dir/?api=1&destination=23.79,90.41&travelmode=driving"
      }
    ]
  }
  ```
- **Database Collections:** `garages`, `serviceBays`, `appointments`
- **Auth & Authorization:** Public.
- **External API Integration:** `backend/app/integrations/google_maps.py`:
  - `BD_CITY_COORDS`: 13 built-in Bangladesh locations (Dhaka, Gulshan, Banani, Tejgaon, Dhanmondi, Uttara, Mirpur, Chattogram/Chittagong, Agrabad, Sylhet, Rajshahi, Khulna).
  - `geocode_location(query)`: Checks `BD_CITY_COORDS` first (`source: "local_bd_gazetteer"`). If unmatched and `settings.GOOGLE_MAPS_API_KEY` is set, calls `https://maps.googleapis.com/maps/api/geocode/json?address={query}, Bangladesh&key={apiKey}` via `httpx.AsyncClient(timeout=8.0)` (`source: "google_maps_geocode"`).
  - `haversine_km(lat1, lng1, lat2, lng2)`: Great-circle distance in km (2 decimal places).
  - `build_directions_url(dest_lat, dest_lng, origin_lat, origin_lng)`: Builds Google Maps driving directions URL.

### 2. List / Get Garages (Shared with Garage Profiling)
- **API / Function Name:** `list_garages`
- **HTTP Method:** `GET`
- **Full Route:** `/api/garages`
- **Source File:** `backend/app/modules/garages/router.py` (lines 61–88)
- **Purpose & Functionality:** Fetches a single garage by `id` (`{ "item": {...} }`) or lists up to 100 garages sorted by `rating` desc (`{ "items": [...] }`). Supports `city` regex filter and `mine=true` (for `garage`/`admin` roles).
- **Database Collections:** `garages`
- **Auth & Authorization:** `Depends(get_optional_user)` (`mine=true` requires role `garage` or `admin`).

### 3. Create Garage (Shared with Garage Profiling)
- **API / Function Name:** `create_garage`
- **HTTP Method:** `POST`
- **Full Route:** `/api/garages`
- **Source File:** `backend/app/modules/garages/router.py` (lines 91–135, `201 Created`)
- **Purpose & Functionality:** Creates a garage with `location: { lat, lng, area }` (falling back to `BD_CITY_COORDS` for the selected `city`), `services`, `phone`, `address`. Logs `garage.create`.
- **Database Collections:** `garages`, `auditLogs`
- **Auth & Authorization:** `Depends(require_roles(["garage", "admin"]))`

### 4. Related Geolocation Endpoints (SOS Roadside Dispatch)
- `GET / POST / PATCH /api/sos` (`backend/app/modules/garages/router.py:451–548`, `require_auth`): Stores user GPS `coords: { lat, lng }` and technician `techCoords: { lat, lng }` in `sosDispatches` and triggers BulkBDSMS notifications.

### How to Modify or Extend the API
- **Return `bayCount` in locator cards:** Include `"bayCount": total_bays` in each item dictionary built inside `garage_locator()` (`garages/router.py`) so `garages.astro` renders accurate bay counts instead of the `|| 2` fallback.
- **Expand local gazetteer:** Add more Bangladesh cities/thanas to `BD_CITY_COORDS` in `backend/app/integrations/google_maps.py` to avoid unnecessary Google Geocoding API calls.
- **Important Considerations:** `GOOGLE_MAPS_API_KEY` is read from `.env` via `app/core/config.py`. Note that `mapsConfig.apiKey` is returned in the public `/api/garages/locator` response — if using a live key in production, restrict it by HTTP referrer in Google Cloud Console.

---

## C. Frontend Page Documentation

| Page / Component | Exact File Location | Purpose & Key UI Elements | Backend APIs Used |
| :--- | :--- | :--- | :--- |
| **Interactive Workshop Locator** | `frontend/src/pages/garages.astro` | Loads Leaflet 1.9.4 CSS/JS; filter bar (`q`, `city`, `service`, `radiusKm`, `verifiedOnly`); "Use My Location" GPS button (`navigator.geolocation.getCurrentPosition` with manual fallback notice); interactive `#workshop-map` with color-coded circle markers (emerald = certified, amber = unverified, blue = user origin) and popups; workshop cards showing distance, open slots, services, Google Maps Directions link, Details (`/garage?id=...`), and Book (`/booking?garageId=...`) (`workshopLocator()`). | `GET /api/garages/locator` |
| **Single Workshop Detail** | `frontend/src/pages/garage.astro` | Displays single garage profile, verification badge, address/phone, service packages with duration & BDT pricing, and links to booking (`/booking`) and garage financing (`/garage-financing`). | `GET /api/garages?id=...` |

### How to Modify Frontend Integration
- Map initialization and marker rendering live in `workshopLocator()` inside `frontend/src/pages/garages.astro`. To switch to native Google Maps JS SDK tiles when `mapsConfig.hasLiveKey` is true, conditionally load the Google Maps script using `mapsConfig.apiKey` instead of `L.tileLayer(...)`.

---

## D. Backend-Frontend Connection

```text
Frontend Page (frontend/src/pages/garages.astro, garage.astro)
    │
    ▼
Alpine.js workshopLocator() + Browser Geolocation API + Leaflet.js + window.msApi
    │  GET /api/garages/locator?lat=...&lng=...&q=...&city=...&service=...&radiusKm=...&verifiedOnly=...
    ▼
FastAPI Garages Router (backend/app/modules/garages/router.py -> garage_locator)
    │
    ▼
Geolocation Engine (backend/app/integrations/google_maps.py)
    │  - Local BD_CITY_COORDS gazetteer lookup -> fallback to Google Maps Geocoding API (httpx)
    │  - Haversine distance calculation & Google Maps Directions URL builder
    ▼
MongoDB Atlas (garages, serviceBays, appointments)
    │  - Filters garages, counts bays & today's active bookings for openSlotsToday
    ▼
JSON Response ({ mapsConfig, origin, total, items[] })
    │
    ▼
Frontend UI Update (Leaflet circle markers & popups refreshed + workshop cards re-rendered)
```
