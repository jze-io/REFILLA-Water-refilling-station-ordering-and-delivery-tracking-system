# 💧 Water Refilling Station: Ordering & Delivery Tracking

A web app for a neighborhood water refilling station. Customers order 20-liter
refills for delivery, drivers work through the day's delivery list, and the
admin keeps track of orders, container stock, and daily sales.

**Stack:** Python · FastAPI · PostgreSQL · SQLAlchemy 2 · Alembic · vanilla HTML/JS · pytest · Docker Compose · Nginx

## Features

- **Customers** register, log in, order refills with a delivery address and a
  preferred date and time slot, follow each order's status, and cancel orders
  that haven't been confirmed yet.
- **Drivers** see today's deliveries sorted by time slot, tap *Start delivery*,
  then *Mark delivered* and record how many empty containers they collected.
- **Admins** confirm or cancel orders, see the day's orders, full and empty
  container counts and sales total, and record refills or correct stock counts.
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
    placed --> confirmed : admin<br/>(full stock − qty)
    placed --> cancelled : customer or admin
    confirmed --> out_for_delivery : driver or admin<br/>(driver assigned)
    confirmed --> cancelled : admin<br/>(full stock + qty)
    out_for_delivery --> delivered : driver or admin<br/>(empty stock + empties returned)
    delivered --> [*]
    cancelled --> [*]
```

### Database

```mermaid
erDiagram
    users ||--o{ orders : "places (customer_id)"
    users ||--o{ orders : "delivers (driver_id)"
    time_slots ||--o{ orders : "scheduled in"
    orders ||--|{ order_items : contains

    users {
        int id PK
        string email UK
        string password_hash
        string full_name
        string phone
        enum role "customer | driver | admin"
        bool is_active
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
```

## Quick start (Docker)

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/).

```bash
# 1. Create your settings file and fill in every CHANGE_ME value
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
#   FRONTEND_DIR=../frontend

alembic upgrade head            # create the tables
python -m scripts.seed          # starting data
uvicorn app.main:app --reload   # http://localhost:8000
```

## Tests

```bash
cd backend
pytest
```

The 81 tests use an in-memory SQLite database, so they don't need PostgreSQL.
To run them against PostgreSQL, set `TEST_DATABASE_URL` to an **empty** test
database, because every table is dropped after each test.

| File | What it covers |
|---|---|
| `test_status_rules.py` | Every possible status move (all 25 pairs) is allowed or rejected correctly, plus which role may make each move |
| `test_order_status_api.py` | The full order flow through the API, invalid moves (409), wrong role (403), other customers' orders (404), requests without a login (401) |
| `test_stock.py` | Stock goes down on confirm, back up on cancel, empties are added on delivery, overselling is refused, refills work, the dashboard totals are right |
| `test_orders_api.py` | Register and log in, order validation, full time slots, customers only see their own orders, the driver list is sorted by time slot |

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
| PATCH | `/orders/{id}/status` | 🔒 by rule | Change status: `{"status": "...", "empties_returned": 0}` |
| GET | `/driver/deliveries` | 🔒 driver, admin | Today's deliveries (or `?delivery_date=`) sorted by time slot |
| GET | `/admin/dashboard` | 🔒 admin | Day's orders, stock counts, sales total (`?delivery_date=`) |
| GET | `/admin/inventory` | 🔒 admin | Stock counts |
| PUT | `/admin/inventory` | 🔒 admin | Overwrite stock counts after a physical count |
| POST | `/admin/inventory/restock` | 🔒 admin | Refill containers: `{"quantity": n}` moves n from empty to full |
| GET | `/health` | public | Health check (used by Docker) |

**Error codes:** `401` not logged in · `403` your role can't do this ·
`404` not found (including other customers' orders) · `409` not allowed in
the order's current state (bad status move, not enough stock, full time slot) ·
`422` invalid input.

## Business rules

| Rule | Where it's enforced |
|---|---|
| Allowed status moves and who may make them | `backend/app/status_rules.py` |
| Stock changes on confirm, cancel and delivery | `order_service.change_status` |
| A driver can only complete a delivery they started | `order_service.change_status` |
| Customers can't order for past dates or full time slots | `order_service.create_order` |
| Sales total = orders **delivered** that day (cash on delivery) | `order_service.daily_dashboard` |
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
│   │   ├── order_service.py   # business logic
│   │   ├── security.py        # bcrypt + JWT
│   │   ├── deps.py            # login and role checks
│   │   ├── errors.py          # business errors mapped to HTTP codes
│   │   └── routers/           # auth, orders, driver, admin, time_slots
│   ├── alembic/versions/      # database migrations
│   ├── scripts/seed.py        # starting data
│   ├── tests/
│   └── Dockerfile
├── frontend/                  # index (login), customer, driver, admin pages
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
- Public sign-up can only create customers. Staff accounts come from the seed script.
- The pages build HTML with `textContent`, never `innerHTML` with user data,
  and Nginx sends a Content-Security-Policy header, which together protect
  against script injection (XSS).
- Only Nginx is exposed. PostgreSQL and the API are on Docker's private network.
- For a real deployment, add HTTPS (e.g. a TLS certificate in Nginx), and
  consider moving the token from `localStorage` to an HttpOnly cookie.

## Ideas for next versions

- Admin pages for managing time slots and staff accounts
- Cash collected per driver; payment status per order
- Other container sizes (the `item_type` column is ready for it)
- SMS or email notifications when an order's status changes
- A history table of every stock movement, for auditing
- GitHub Actions to run the tests on every push
