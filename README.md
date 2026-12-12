# 💧 Refilla: Water Refill Ordering & Delivery Tracking

**Refilla** is a web app for a neighborhood water refilling station. Customers order gallon
refills and pay with GCash before delivery, drivers work through the day's
delivery list and photograph each handover, and the admin verifies payments,
tracks stock and sales, and keeps records of every order, driver and action.

**Stack:** Python · FastAPI · PostgreSQL · SQLAlchemy 2 · Alembic · vanilla HTML/JS · pytest · Docker Compose · Nginx

## Features

- **Customers** register, log in, order gallons with a delivery address and a
  preferred date and time slot, **pay with GCash** (reference number + receipt
  screenshot), follow each order's status, and cancel orders that haven't been
  confirmed yet.
- **Drivers** start and end their **shift**, see today's deliveries sorted by
  time slot, tap *Start delivery*, then take a **proof-of-delivery photo** and
  record how many empty gallons they collected.
- **Admins** **verify or reject GCash payments**, confirm or cancel orders,
  track refunds, see the day's numbers (stock, sales), search all **order
  records** and export them to CSV, read the **activity log**, and manage
  **drivers** (who is on duty, add or deactivate accounts).
- **Anti-scam rules:** an order only leaves the station after its GCash payment
  is verified; a GCash reference number can never be used twice; a delivery
  can't be completed without a photo.
- **Status rules are enforced on the server.** Orders move strictly through
  `placed → confirmed → out_for_delivery → delivered`, or are `cancelled`
  before they go out. Anything else, such as `placed → delivered`, is
  rejected with `409 Conflict`.
- **Stock stays consistent.** Confirming an order takes full containers from
  stock, and cancelling a confirmed order puts them back. Each status change
  and its stock update are saved together in one transaction, and the stock
  row is locked while it changes, so two admins can't sell the same
  containers twice.
- **Role-based access control** on every endpoint (customer, driver, admin).
- **Safe photo uploads:** every upload is checked to be a real image, resized,
  stripped of hidden metadata (such as GPS location) and stored privately.
  Only the admin and the people involved in that order can open it.

## Architecture

```mermaid
flowchart LR
    subgraph Browser
        C[Customer page]
        D[Driver page]
        A[Admin dashboard]
    end

    subgraph Docker Compose
        N[Nginx<br/>reverse proxy +<br/>static files]
        API[FastAPI app<br/>Uvicorn]
        DB[(PostgreSQL)]
    end

    C & D & A -- "HTTP :8080" --> N
    N -- "/  (HTML, JS, CSS)" --> N
    N -- "/api/*" --> API
    API -- "SQLAlchemy" --> DB
```

Inside the API, each request goes through three layers:

```
routers/        HTTP: parse the request, check the login and role, return JSON
   │
order_service   business logic: create orders, change status, update stock (one transaction each)
   │
status_rules    the allowed status moves and who may make them (pure Python, no database)
   │
models          SQLAlchemy tables
```

### Order status flow

```mermaid
stateDiagram-v2
    [*] --> placed : customer orders
    placed --> placed : customer pays by GCash<br/>admin verifies payment
    placed --> confirmed : admin, payment verified<br/>(full stock − qty)
    placed --> cancelled : customer or admin
    confirmed --> out_for_delivery : on-duty driver or admin<br/>(driver assigned)
    confirmed --> cancelled : admin<br/>(full stock + qty)
    out_for_delivery --> delivered : driver or admin, with photo<br/>(empty stock + empties returned)
    delivered --> [*]
    cancelled --> [*]
```

A cancelled order that the customer already paid for is marked **refund
needed** until the admin records that the money was sent back.

### Database

```mermaid
erDiagram
    users ||--o{ orders : "places (customer_id)"
    users ||--o{ orders : "delivers (driver_id)"
    time_slots ||--o{ orders : "scheduled in"
    orders ||--|{ order_items : contains
    orders ||--o{ payments : "paid by"
    orders ||--o| delivery_proofs : "proven by"
    orders ||--o{ activity_logs : "logged in"
    users ||--o{ driver_shifts : works
    users ||--o{ activity_logs : "acts in"

    users {
        int id PK
        string email UK
        string password_hash
        string full_name
        string phone
        enum role "customer | driver | admin"
        bool is_active
        bool is_on_duty
    }
    time_slots {
        int id PK
        string label
        time start_time
        time end_time
        int max_orders
        bool is_active
    }
    orders {
        int id PK
        int customer_id FK
        int driver_id FK "nullable"
        int time_slot_id FK
        date delivery_date
        text delivery_address
        enum status
        numeric total_amount
        int empties_returned
        enum refund_status "none | needed | refunded"
        timestamptz confirmed_at
        timestamptz delivered_at
        timestamptz cancelled_at
    }
    order_items {
        int id PK
        int order_id FK
        string item_type
        int quantity
        numeric unit_price
        numeric subtotal
    }
    inventory {
        int id PK
        string item_type UK
        int full_count
        int empty_count
    }
    payments {
        int id PK
        int order_id FK
        numeric amount
        string reference_no UK "13-digit GCash ref"
        string receipt_path
        enum status "submitted | verified | rejected"
        int reviewed_by_id FK
        text reject_reason
    }
    delivery_proofs {
        int id PK
        int order_id FK,UK
        string photo_path
        int uploaded_by_id FK
    }
    activity_logs {
        int id PK
        int actor_id FK
        enum action
        int order_id FK
        string from_status
        string to_status
        text note
        timestamptz created_at
    }
    driver_shifts {
        int id PK
        int driver_id FK
        timestamptz started_at
        timestamptz ended_at
    }
```

## Quick start (Docker)

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/).

```bash
# 1. Create your settings file and fill in every CHANGE_ME value
#    (including the station's GCASH_NUMBER and GCASH_NAME)
cp .env.example .env
#    Make a JWT secret with:
#    python -c "import secrets; print(secrets.token_urlsafe(48))"

# 2. Build and start everything (database migrations run automatically)
docker compose up --build -d

# 3. One time only: create the admin and driver accounts, time slots and starting stock
docker compose exec api python -m scripts.seed
```

Open **http://localhost:8080**:

| Who | How to log in |
|---|---|
| Customer | Click *Create account* |
| Admin | `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` from your `.env` |
| Driver | `SEED_DRIVER_EMAIL` / `SEED_DRIVER_PASSWORD` from your `.env` |

Interactive API docs: **http://localhost:8080/api/docs**

Stop with `docker compose down`. Add `-v` to also delete the database.

## Running without Docker (development)

You need Python 3.12+ and a PostgreSQL server.

```bash
cd backend
python -m venv .venv
.venv\Scripts\activate          # Windows  (macOS/Linux: source .venv/bin/activate)
pip install -r requirements-dev.txt

# In the project-root .env, point DATABASE_URL at your local PostgreSQL and
# add this line so the API also serves the HTML pages:
#   FRONTEND_DIR=../public

alembic upgrade head            # create the tables
python -m scripts.seed          # starting data
uvicorn app.main:app --reload   # http://localhost:8000
```

Just trying it out? Instead of PostgreSQL you can use a local SQLite file:
`DATABASE_URL=sqlite+pysqlite:///./water.db`.

## Deploying to Vercel

On Vercel, the pages in `public/` are served by its CDN and the FastAPI app
runs as a serverless function (`index.py` points Vercel to it). A serverless
function has no lasting disk, so two hosted services take over:

| Need | On Vercel |
|---|---|
| Database | **Neon** PostgreSQL (Vercel Marketplace, free tier) |
| GCash receipts and delivery photos | **Vercel Blob**, a *private* store (photos are only readable through the API) |

Vercel's free Hobby plan is for personal, non-commercial projects. A station
taking real orders needs the Pro plan.

**1. Create the project**
1. Push this repository to GitHub.
2. Sign in at [vercel.com](https://vercel.com) with GitHub, click **Add New → Project**
   and import the repository. Keep the Root Directory at the repository root;
   Vercel detects FastAPI.
3. Before deploying, open **Environment Variables** and add:

   | Name | Value |
   |---|---|
   | `JWT_SECRET` | a long random string: `python -c "import secrets; print(secrets.token_urlsafe(48))"` |
   | `GCASH_NUMBER` | the station's GCash number |
   | `GCASH_NAME` | the account name customers see in GCash |
   | `REFILL_PRICE` | e.g. `25.00` |
   | `STATION_TIMEZONE` | `Asia/Manila` |

**2. Add the database and photo storage** (project page → **Storage**)
1. **Create Database → Neon** and connect it to the project. This adds
   `DATABASE_URL` (the pooled connection, which the app uses) and an
   unpooled one for migrations. If your Neon setup names them differently,
   add `DATABASE_URL` yourself with the pooled connection string.
2. **Create → Blob**, choose **Private** access, and connect it to the
   project. The app then stores photos there automatically.
3. Redeploy (Deployments → ⋯ → Redeploy) so the new variables apply.

**3. Create the tables and the staff accounts** (once, from your PC)

Use the database's **unpooled** connection string from the Neon/Vercel dashboard:

```powershell
cd backend
$env:DATABASE_URL = "postgres://...unpooled connection string..."
$env:JWT_SECRET = "not-used-here"
$env:SEED_ADMIN_EMAIL = "you@example.com";  $env:SEED_ADMIN_PASSWORD = "a-strong-password"
$env:SEED_DRIVER_EMAIL = "driver@example.com"; $env:SEED_DRIVER_PASSWORD = "another-strong-password"
.venv\Scripts\alembic upgrade head
.venv\Scripts\python -m scripts.seed
```

Run `alembic upgrade head` again whenever a new migration is added.

**4. Open** `https://<your-project>.vercel.app`. Every push to `main`
deploys again automatically.

Things that differ from the Docker setup:
- **Uploads:** limited to 4 MB per photo, because Vercel refuses requests over
  4.5 MB. Phone photos are shrunk in the browser before upload, so they fit.
- **Security headers:** set in `vercel.json` instead of `nginx.conf`.
- **GCash QR image:** `GCASH_QR_PATH` points to a file on the server, so on
  Vercel leave it unset. Customers then pay with the GCash number shown.

## Tests

```bash
cd backend
pytest
```

The 135 tests use an in-memory SQLite database and a temporary upload folder,
so they don't need PostgreSQL. To run them against PostgreSQL, set
`TEST_DATABASE_URL` to an **empty** test database, because every table is
dropped after each test.

| File | What it covers |
|---|---|
| `test_status_rules.py` | Every possible status move (all 25 pairs) is allowed or rejected correctly, plus which role may make each move |
| `test_order_status_api.py` | The full order flow through the API, invalid moves (409), wrong role (403), other customers' orders (404), requests without a login (401) |
| `test_stock.py` | Stock goes down on confirm, back up on cancel, empties are added on delivery, overselling is refused, refills work, the dashboard totals are right |
| `test_orders_api.py` | Register and log in, order validation, full time slots, customers only see their own orders, the driver list is sorted by time slot |
| `test_payments.py` | GCash flow, 13-digit references, a reference can't be reused, verify/reject/resubmit, unpaid orders can't be confirmed, receipt privacy, fake images refused, GPS metadata removed, refunds |
| `test_delivery_and_drivers.py` | No delivery without a photo, photo privacy, failed uploads leave no files, shifts, off-duty drivers blocked, the admin's driver list, adding and deactivating drivers |
| `test_records_and_activity.py` | Order search, filters and paging, CSV export (including protection against spreadsheet formulas), the activity log of an order's whole life, failed actions aren't logged |

## API endpoints

All endpoints are under `/api`. 🔒 means a bearer token is required.

| Method | Path | Who | Description |
|---|---|---|---|
| POST | `/auth/register` | public | Create a customer account |
| POST | `/auth/login` | public | Log in (form fields `username`, `password`) → JWT |
| GET | `/auth/me` | 🔒 any | Current user |
| GET | `/time-slots` | 🔒 any | Active delivery time slots |
| POST | `/time-slots` | 🔒 admin | Add a time slot |
| GET | `/pricing` | public | Current refill price |
| POST | `/orders` | 🔒 customer | Place an order |
| GET | `/orders` | 🔒 customer, admin | Customers: own orders. Admin: all. Filters: `?delivery_date=&status=` |
| GET | `/orders/{id}` | 🔒 owner, driver, admin | One order |
| PATCH | `/orders/{id}/status` | 🔒 by rule | Change status: `{"status": "..."}` (delivering needs `/deliver`) |
| POST | `/orders/{id}/payments` | 🔒 customer (owner) | Report a GCash payment, multipart: `reference_no`, `receipt` image |
| POST | `/orders/{id}/deliver` | 🔒 driver, admin | Mark delivered with proof, multipart: `photo`, `empties_returned` |
| GET | `/orders/{id}/delivery-proof/photo` | 🔒 admin, owner, its driver | The delivery photo |
| POST | `/orders/{id}/refund` | 🔒 admin | Record that a cancelled, paid order was refunded |
| GET | `/payment-info` | 🔒 any | The station's GCash number and name (`/payment-info/qr` for the QR image) |
| GET | `/payments/{id}/receipt` | 🔒 admin, owner | The GCash receipt screenshot |
| POST | `/payments/{id}/verify` | 🔒 admin | The money arrived: the order can be confirmed |
| POST | `/payments/{id}/reject` | 🔒 admin | No matching payment: `{"reason": "..."}`, the customer can pay again |
| GET | `/driver/deliveries` | 🔒 driver, admin | Today's deliveries (or `?delivery_date=`) sorted by time slot |
| GET | `/driver/shift` | 🔒 driver | Am I on duty, and since when? |
| POST | `/driver/shift/start`, `/driver/shift/end` | 🔒 driver | Go on duty / off duty |
| GET | `/admin/dashboard` | 🔒 admin | Day's orders, stock, sales, payments to verify, refunds needed |
| GET | `/admin/inventory` | 🔒 admin | Stock counts |
| PUT | `/admin/inventory` | 🔒 admin | Overwrite stock counts after a physical count |
| POST | `/admin/inventory/restock` | 🔒 admin | Refill gallons: `{"quantity": n}` moves n from empty to full |
| GET | `/admin/orders` | 🔒 admin | Order records: `?q=&date_from=&date_to=&status=&payment=&limit=&offset=` |
| GET | `/admin/orders.csv` | 🔒 admin | The same search as a CSV download |
| GET | `/admin/activity` | 🔒 admin | Activity log: `?action=&order_id=&actor_id=&limit=&offset=` |
| GET, POST | `/admin/drivers` | 🔒 admin | List drivers (on duty, on the road, delivered today) / add a driver |
| PATCH | `/admin/drivers/{id}` | 🔒 admin | `{"is_active": false}` deactivates, `true` reactivates |
| POST | `/admin/drivers/{id}/end-shift` | 🔒 admin | End a shift the driver forgot to end |
| GET | `/admin/drivers/{id}/shifts` | 🔒 admin | A driver's recent shifts |
| GET | `/health` | public | Health check (used by Docker) |

**Error codes:** `401` not logged in · `403` your role can't do this ·
`404` not found (including other customers' orders) · `409` not allowed in
the order's current state (bad status move, not enough stock, full time slot) ·
`422` invalid input or not a real photo.

## Business rules

| Rule | Where it's enforced |
|---|---|
| Allowed status moves and who may make them | `backend/app/status_rules.py` |
| Stock changes on confirm, cancel and delivery | `order_service._apply_status_change` |
| Confirming needs a verified GCash payment | `order_service._apply_status_change` |
| Only on-duty drivers take deliveries out | `order_service._apply_status_change` |
| Delivering needs a photo; only the driver who took it out completes it | `order_service._apply_status_change`, `deliver_with_proof` |
| GCash reference: 13 digits, never reused, one pending payment per order | `payment_service.submit_payment` + unique column |
| Cancelling a paid order marks it "refund needed" | `order_service._apply_status_change` |
| Uploaded photos: real images only, resized, metadata removed | `app/uploads.py` |
| Every change is logged in the same transaction | `app/activity.py` |
| Customers can't order for past dates or full time slots | `order_service.create_order` |
| Sales total = orders **delivered** that day (paid by GCash beforehand) | `order_service.daily_dashboard` |
| "Today" is based on `STATION_TIMEZONE`, not the server clock | `order_service.station_today` |
| Prices are copied onto each order, so price changes don't affect old orders | `order_items.unit_price` |

## Project structure

```
├── backend/
│   ├── app/
│   │   ├── main.py            # FastAPI app, error handler, router setup
│   │   ├── config.py          # settings from environment variables
│   │   ├── database.py        # engine + session
│   │   ├── models.py          # SQLAlchemy tables
│   │   ├── schemas.py         # request and response shapes (Pydantic)
│   │   ├── status_rules.py    # the order status rules
│   │   ├── order_service.py   # orders, stock, delivery proof, refunds
│   │   ├── payment_service.py # GCash payments: submit, verify, reject
│   │   ├── driver_service.py  # shifts and driver accounts
│   │   ├── records_service.py # order search + CSV export
│   │   ├── activity.py        # the activity log
│   │   ├── uploads.py         # safe photo storage
│   │   ├── security.py        # bcrypt + JWT
│   │   ├── deps.py            # login and role checks
│   │   ├── errors.py          # business errors mapped to HTTP codes
│   │   └── routers/           # auth, orders, payments, driver, admin, time_slots
│   ├── alembic/versions/      # database migrations
│   ├── scripts/seed.py        # starting data
│   ├── tests/
│   └── Dockerfile
├── public/                    # the pages: login, customer, driver, 4 admin pages (CSS, JS, fonts)
├── index.py                   # Vercel entry point (loads backend/app/main.py)
├── vercel.json                # Vercel: function settings and security headers
├── requirements.txt           # Vercel: installs backend/requirements.txt
├── nginx/nginx.conf
├── docker-compose.yml
└── .env.example
```

## Changing the database

1. Edit `backend/app/models.py`
2. `alembic revision --autogenerate -m "describe the change"`
3. Read the generated file in `alembic/versions/`, then run `alembic upgrade head`

## Security notes

- No secrets in the code: everything comes from `.env`, which git ignores.
- Passwords are hashed with bcrypt. Logins return a JWT that expires after
  `ACCESS_TOKEN_MINUTES`.
- Public sign-up can only create customers. Staff accounts come from the seed
  script or the admin's Drivers page; deactivated accounts are locked out
  immediately.
- Uploaded photos are re-encoded server-side (no hidden metadata or embedded
  content survives), size-limited, stored under random names outside the web
  folder, and served only to the people allowed to see them.
- The CSV export neutralises cells that start with `=`, `+`, `-` or `@`, so a
  customer can't plant a spreadsheet formula in their name or address.
- The pages build HTML with `textContent`, never `innerHTML` with user data,
  and Nginx sends a Content-Security-Policy header, which together protect
  against script injection (XSS).
- Only Nginx is exposed. PostgreSQL and the API are on Docker's private network.
- For a real deployment, add HTTPS (e.g. a TLS certificate in Nginx), and
  consider moving the token from `localStorage` to an HttpOnly cookie.

## Ideas for next versions

- Automatic GCash confirmation through a payment provider (e.g. PayMongo),
  instead of manual verification
- Admin page for managing time slots
- Other container sizes (the `item_type` column is ready for it)
- SMS or email notifications when an order's status changes
- GitHub Actions to run the tests on every push
