# CareSync Server

Express + TypeScript + MongoDB Native Driver REST API powering the **CareSync** healthcare specialist discovery and appointment booking platform.

## Features

- **Authentication & Authorization**: Verifies signed EdDSA (`Ed25519`) JWTs minted by Better Auth (`caresync-client`) against MongoDB `jwks` (with HTTP `/api/auth/jwks` fallback) and performs live DB user checks for `role` (`patient`, `operator`, `admin`) and `isBlocked` status.
- **Public Discovery & Search**: Server-side doctor filtering by keyword, department, location, min/max fee, sorting, and pagination using `.skip()` and `.limit()`.
- **Departments Management**: Public listing and admin CRUD/activation endpoints.
- **Schedule & Slot Management**: Operator-scoped slot creation, editing, blocking/unblocking, and deletion with overlap prevention and doctor schedule write locking.
- **Atomic Appointment Booking**: Prevents double-booking and slot collisions with atomic slot updates, unique `slotId` index, and ownership-scoped status transitions.
- **Payments & PDFKit Invoices**: SSLCommerz Sandbox/Live checkout initiation, server-side Validation API verification on callbacks/IPN, idempotent state updates, and real server-generated PDF invoices via **PDFKit** (`GET /api/v1/payments/:paymentId/invoice`) strictly for verified paid transactions.
- **Reviews & Saved Specialists**: Completed-appointment reviews with MongoDB-aggregated ratings and patient saved doctors.
- **AI Health Assistant**: Backend-only **Google Gemini** integration (`POST /api/v1/assistant/chat`) with medical-safety instructions, real department suggestions, and conversation history in `aiConversations`.
- **Analytics**:
  - `GET /api/v1/analytics/public` — Live platform metrics
  - `GET /api/v1/analytics/operator` — MongoDB aggregation (`$match`, `$group`, `$project`) for verified revenue, monthly appointment volume, and average ratings
  - `GET /api/v1/analytics/admin` — Global user, doctor, department, appointment, payment, revenue, and top-specialty aggregations

## Tech Stack

- Node.js, Express 4, TypeScript
- MongoDB Native Driver (`mongodb`)
- PDFKit (`pdfkit`)
- Google Gemini REST API
- SSLCommerz Sandbox / Live Gateway

## Module Convention

Every module under `src/modules/<module>/` follows:
- `<module>.routes.ts`
- `<module>.controller.ts`
- `<module>.model.ts`
- `<module>.service.ts`

External integrations live in `src/integrations/` (`sslcommerz.ts`, `gemini.ts`, `pdf-invoice.ts`).

## Environment Variables

Copy `.env.example` to `.env` and fill in your credentials:

```env
PORT=5000
NODE_ENV=development
CLIENT_URL=http://localhost:3000
SERVER_URL=http://localhost:5000
MONGODB_URI=
DATABASE_NAME=CareSync
BETTER_AUTH_SECRET=
BETTER_AUTH_URL=http://localhost:3000
SSL_STORE_ID=
SSL_STORE_PASSWORD=
SSL_IS_LIVE=false
GEMINI_API_KEY=
GEMINI_MODEL=gemini-3.5-flash-lite
```

## Development & Verification Commands

```bash
npm install
npm run dev        # Start dev server with tsx watch
npm run typecheck  # TypeScript check
npm run build      # Compile to dist/
npm start          # Run production build
npm test           # Run test suite
```

## Key API Endpoints (`/api/v1`)

| Prefix | Highlights |
| --- | --- |
| `/health` | Service health check |
| `/auth/me` | Verify JWT and return live user |
| `/users` | `GET/PATCH /me`, `GET/PUT/DELETE /me/saved-doctors` |
| `/departments` | Public list/detail, Admin create/update/activate/deactivate |
| `/doctors` | Public search/featured/detail/slots, Operator `/me` profile, Admin verify/reject/suspend/reactivate |
| `/slots` | Public doctor slots, Operator CRUD + block/unblock |
| `/appointments` | Patient booking & cancel, Operator queue & status transitions, Admin oversight |
| `/payments` | `/config`, `POST /initiate`, `/callback/success|fail|cancel|ipn`, `/my`, `/operator`, `/`, `GET /:paymentId/invoice` |
| `/reviews`, `/doctors/:doctorId/reviews`, `/appointments/:appointmentId/reviews` | Public reviews & patient review creation |
| `/assistant` | `GET /status`, `POST /chat`, `GET/DELETE /conversations` |
| `/analytics` | `GET /public`, `GET /operator`, `GET /admin` |
| `/admin` | User management, doctor verification, departments, appointments, payments |
