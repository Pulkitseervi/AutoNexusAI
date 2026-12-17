# AutoNexus AI

AutoNexus AI is an independent automotive business intelligence platform for two-wheeler service centres. This repository contains a React web app, an Express API, Supabase Authentication, PostgreSQL role-based authorization, inventory and service workflows, financial document intake, AI-assisted extraction, review, costing, payments, and reporting.

The implementation includes login and protected routes, Admin/Employee permissions, inventory and service screens, auditable stock movements, PDF/XLSX/XLS document upload, OCR and text extraction hooks, structured extraction review, manual financial entry, GST validation, purchase costs, FIFO cost allocation, and financial analytics. Vehicle sales and multi-branch management remain outside the confirmed scope.

## Technology

- **Frontend:** React, Vite, Tailwind CSS, React Router, and Recharts
- **Backend:** Node.js and Express
- **Database platform:** Supabase PostgreSQL, accessed from the API with `@supabase/supabase-js`
- **Project layout:** npm workspaces for the web app, API, and shared package

The project uses free and open-source application dependencies. No paid API or hosting provider is wired into the scaffold. Supabase's hosted free plan has usage limits; use the project within those limits or choose an appropriate self-hosted setup.

## Project layout

```text
apps/
  web/                 React + Vite application
  api/                 Express API and server-side Supabase client
packages/
  shared/              Shared API contract constants
supabase/
  migrations/          PostgreSQL schema, role, permission, and RLS migrations
  seed/                Reserved for non-sensitive development seed data
services/
  document-processing/ Python PDF/OCR/XLS processing worker
infra/
  docker/              Reserved for future deployment configuration
docs/                  Project documentation
```

Authentication is implemented under `apps/web/src/features/auth` and `apps/api/src/modules/auth`. Inventory and service APIs are implemented under `apps/api/src/modules`.

## Requirements

- Node.js **22.12 or newer** and npm
- A Supabase project with email/password Auth enabled

## Run locally

From the repository root, create a local environment file:

```powershell
Copy-Item .env.example .env
```

Set the four Supabase variables in `.env`: the `VITE_` URL/key for browser Auth, and the server-side URL/publishable key for Express token verification and user-scoped database queries. The publishable key is intended for client use; do not add a Supabase secret or `service_role` key to frontend variables.

Apply the migrations in timestamp order from `supabase/migrations/` in the Supabase SQL Editor, then follow [the authentication setup guide](docs/authentication-and-authorization.md) to disable public signups and promote the first invited account to Admin. The auth migration provisions every new Auth user as Employee by default. Migrations are not applied automatically by the app.

Install workspace dependencies:

```powershell
npm install
```

Start the API in one terminal:

```powershell
npm run dev:api
```

Start the web app in another terminal:

```powershell
npm run dev:web
```

Install the document worker requirements and create a worker-only environment file. Do not copy the worker service-role key into the API's `.env`:

```powershell
pip install -r services/document-processing/requirements.txt
Copy-Item .env.worker.example .env.worker
npm run worker:documents
```

The worker extracts text/tables locally and uses the configured OpenAI-compatible provider to classify and structure document data. If AI settings are missing, uploaded files remain private and the staff receipt reports that manual entry is needed; no values are fabricated.

Open <http://127.0.0.1:5173/login>. The frontend restores the Supabase session and calls the protected `/api/auth/me` endpoint through Vite's `/api` development proxy. The API health endpoint remains available at <http://127.0.0.1:3001/api/health>.

To build the frontend:

```powershell
npm run build
```

## Supabase and security

- Keep real settings in the ignored root `.env` file. Never commit it.
- Only the Supabase **publishable key** is used by the browser and API. No secret or legacy `service_role` key is present in this scaffold.
- Express verifies bearer tokens with Supabase Auth and performs database lookups with a request-scoped client carrying that user's token, so PostgreSQL RLS applies.
- The auth migration creates `profiles`, `roles`, `permissions`, and `role_permissions`; the inventory/service migration creates inventory, supplier, and service tables with RLS. Stock and service writes use permission-checked PostgreSQL functions.
- Admin-only permissions are protected by both RLS and a database trigger. Employees cannot update their own profile role or assign permissions.
- The reserved `/api/financial` namespace is deny-by-default: it requires a verified user with the Admin-only profit permission, and no financial endpoints are implemented yet.
- Inventory purchase costs are isolated in an Admin-only table. Employees cannot query purchase costs or inventory valuation. Service and inventory endpoints are documented in [the inventory and services guide](docs/inventory-and-services.md).

## Next step

Inventory and service screens can be added against the API contracts in the feature guide.
