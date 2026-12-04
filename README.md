# Yatralane Travel CRM — Full-Stack Application

A complete, zero-dependency full-stack Travel Agency CRM & Customer Website built with **Node.js (v24)**, **SQLite (`node:sqlite`)**, and a faithful **HTML/CSS/JS** frontend matching every module, workflow, and sample record.

## Project Structure

- `server.js` — Node.js HTTP server, pattern-matching REST API router, RBAC enforcement, static file server
- `db/schema.sql` — Normalized SQLite schema (27 tables with foreign keys and indexes)
- `db/database.js` — SQLite connection (`WAL` mode, foreign keys) and transaction helper
- `db/seed.js` — Idempotent database seeder with all sample packages, leads, customers, departures, bookings, payments, vendors, expenses, quotations, POS services, invoices, appointments, marketing channels/campaigns/coupons, conversations, templates, and automations
- `src/auth.js` — `scrypt` password hashing, timing-safe comparison, HMAC/random session tokens, cookie + bearer auth, RBAC permission checks
- `src/routes/*.js` — Modular REST API routes for every domain (`auth`, `bootstrap`, `public`, `leads`, `appointments`, `customers`, `packages`, `quotations`, `bookings`, `trips`, `vendors`, `billing`, `marketing`, `communication`, `settings`)
- `public/` — Exact frontend UI (`index.html`, `styles.css`, `app.js`) wired to the REST API
- `tests/api.test.js` — End-to-end integration test suite covering auth, RBAC, public forms, CRM lifecycles, and SQLite persistence

## Getting Started

```bash
npm start
```

Open `http://localhost:3000` in your browser.

To reset and re-seed the SQLite database:

```bash
node db/seed.js --force
```

To run the full integration test suite:

```bash
npm test
```

## Demo Accounts (Password: `demo123`)

- **Owner** (`Sravani`): `owner@bluepeak.example` — Everything, including settings
- **Sales manager** (`Kiran`): `kiran@bluepeak.example` — Leads, quotations, bookings, billing and marketing
- **Sales executive** (`Meghana`): `meghana@bluepeak.example` — Leads, customers and quotations
- **Tour coordinator** (`Arjun`): `arjun@bluepeak.example` — Trips, itineraries and operations
- **Accountant** (`Lavanya`): `accounts@bluepeak.example` — Billing, payments, receipts and expenses
