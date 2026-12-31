
# CareSync Server — REST API

CareSync Server is the backend API powering the CareSync healthcare and specialist appointment booking platform. It provides secure RESTful endpoints for authentication verification, user management, doctor profiles, medical departments, appointment scheduling, payments, analytics, AI health assistance, and invoice generation.

Built with Express.js, TypeScript, and MongoDB, the backend follows a modular architecture with centralized authentication, authorization, and error handling.

## 🌐 Project Links

- **Live Frontend:** https://caresync-health.vercel.app
- **Live Backend API:** [BACKEND URL](care-sync-server-six.vercel.app)
- **Client Repository:** [GitHub Client Repository](https://github.com/sazidbinmostafa/CareSync)
- **Server Repository:** [GitHub Server Repository](https://github.com/sazidbinmostafa/care-sync-server)
- **Explanation Video:** caresync-explanation-video.mp4

## ✨ Key Features

### 1. Authentication & Authorization
- Better Auth JWT verification.
- Signed token verification using JWKS.
- Current user verification against MongoDB.
- Role-based authorization middleware.
- Protected API routes.
- Blocked-account access prevention.
- Optional authentication for guest-accessible endpoints.

### 2. User Management
- Retrieve authenticated user profiles.
- Update personal profile information.
- Manage saved specialists.
- Account status verification.
- Protected user-specific resources.

### 3. Doctor Management
- Create and manage professional profiles.
- Retrieve verified specialists.
- Search specialists using multiple filters.
- Department and location filtering.
- Consultation fee filtering.
- Pagination and sorting.
- Doctor verification management.

### 4. Department Management
- Retrieve medical departments.
- Manage department information.
- Public department listing.
- Admin-controlled department management.

### 5. Appointment Management
- Create patient appointments.
- Retrieve appointment records.
- Manage appointment status.
- Verify appointment ownership.
- Prevent unauthorized appointment operations.

### 6. Slot Management
- Create consultation slots.
- Retrieve available slots.
- Update and remove slots.
- Support online and in-person consultations.
- Prevent overlapping or conflicting bookings.

### 7. Payment Integration
- SSLCommerz payment gateway integration.
- Secure payment initiation.
- Payment success, failure, and cancellation handling.
- Backend payment verification.
- Transaction record management.
- Appointment payment status synchronization.
- PDF invoice generation after verified payment.

### 8. Analytics
- Admin platform analytics.
- Operator appointment statistics.
- Revenue aggregation.
- Appointment volume analysis.
- Patient feedback statistics.
- MongoDB aggregation pipelines.

### 9. AI Health Assistant
- Groq-powered conversational AI.
- Health-related preliminary guidance.
- Medical department recommendations.
- Guest chat support.
- Authenticated conversation history.
- Conversation retrieval and deletion.
- Medical safety guidance and disclaimers.

## 🛠️ Technology Stack

| Category | Technology |
|---|---|
| Runtime | Node.js |
| Framework | Express.js |
| Language | TypeScript |
| Database | MongoDB Atlas |
| Authentication | Better Auth JWT |
| Token Verification | JWKS / EdDSA |
| AI Integration | Groq SDK |
| Payment Gateway | SSLCommerz |
| PDF Generation | PDFKit |
| Validation | Express middleware |
| Testing | Node.js Test Runner |
| Development | tsx |
| Deployment | Vercel / Render |

## 📁 Project Structure

The backend follows a modular architecture. Each module separates routes, controllers, services, and database models.

```text
caresync-server/
├── src/
│   ├── app.ts
│   ├── server.ts
│   │
│   ├── config/
│   │   ├── db.ts
│   │   └── env.ts
│   │
│   ├── integrations/
│   │   ├── gemini.ts
│   │   ├── groq.ts
│   │   ├── pdf-invoice.ts
│   │   └── sslcommerz.ts
│   │
│   ├── middlewares/
│   │   ├── authenticate.ts
│   │   ├── authorize.ts
│   │   ├── error-handler.ts
│   │   ├── not-found.ts
│   │   └── validate-request.ts
│   │
│   ├── modules/
│   │   ├── admin/
│   │   ├── analytics/
│   │   ├── appointments/
│   │   ├── assistant/
│   │   │   └── providers/
│   │   ├── departments/
│   │   ├── doctors/
│   │   ├── payments/
│   │   ├── reviews/
│   │   ├── slots/
│   │   └── users/
│   │
│   └── utils/
│       ├── api-response.ts
│       ├── app-error.ts
│       ├── constants.ts
│       └── helpers.ts
│
├── scripts/
│   └── seed-dev.ts
│
├── tests/
├── package.json
├── tsconfig.json
├── .env.example
└── README.md
```

## ⚙️ Installation & Local Setup

### Prerequisites

- Node.js (LTS recommended).
- npm.
- Git.
- MongoDB Atlas account.
- Better Auth configured in the CareSync client.
- Groq API key for AI functionality.
- SSLCommerz sandbox credentials for payment testing.

### 1. Clone the Repository

```bash
git clone https://github.com/sazidbinmostafa/care-sync-server.git
```

```bash
cd caresync-server
```

### 2. Install Dependencies

```bash
npm install
```

### 3. Configure Environment Variables

Create a `.env` file in the project root.

```env
# Application
NODE_ENV=development
PORT=5000

# Frontend URL
CLIENT_URL=http://localhost:3000

# Backend URL
SERVER_URL=http://localhost:5000

# MongoDB
MONGODB_URI=your_mongodb_connection_string
DATABASE_NAME=DB-NAME

# Better Auth
BETTER_AUTH_SECRET=your_better_auth_secret
BETTER_AUTH_URL=http://localhost:3000

# SSLCommerz
SSL_STORE_ID=your_ssl_store_id
SSL_STORE_PASSWORD=your_ssl_store_password
SSL_IS_LIVE=false

# Groq AI
GROQ_API_KEY=your_groq_api_key
GROQ_MODEL=your_ai_model
```

**Important:** Never commit `.env` files, database credentials, payment credentials, or API keys to GitHub.

### 4. Start the Development Server

Run:

```bash
npm run dev
```

The backend will start at:

```text
http://localhost:5000
```

### 5. Verify the API

Health check:

```http
GET http://localhost:5000/health
```

Versioned health check:

```http
GET http://localhost:5000/api/v1/health
```

Expected response:

```json
{
  "success": true,
  "data": {
    "service": "caresync-server",
    "status": "ok",
    "timestamp": "2026-01-01T00:00:00.000Z"
  },
  "message": "CareSync API is running"
}
```

### 6. Build for Production

```bash
npm run build
```

### 7. Start Production Server Locally

```bash
npm start
```

## 📡 API Architecture

All versioned API endpoints use the following base URL:

```text
/api/v1
```

### Main API Modules

| Module | Base Endpoint | Description |
|---|---|---|
| Users | `/api/v1/users` | User profiles and saved specialists |
| Doctors | `/api/v1/doctors` | Doctor profiles and specialist search |
| Departments | `/api/v1/departments` | Medical departments |
| Slots | `/api/v1/slots` | Consultation availability |
| Appointments | `/api/v1/appointments` | Appointment management |
| Payments | `/api/v1/payments` | Payment initiation and verification |
| Admin | `/api/v1/admin` | Administrative operations |
| Analytics | `/api/v1/analytics` | Platform and operator analytics |
| Assistant | `/api/v1/assistant` | AI health assistant |
| Reviews | `/api/v1` | Doctor reviews |

### Health Endpoints

```http
GET /
GET /health
GET /api/v1/health
GET /api/v1
```

### AI Assistant Endpoints

```http
GET    /api/v1/assistant/status
POST   /api/v1/assistant/chat
GET    /api/v1/assistant/conversations
GET    /api/v1/assistant/conversations/:sessionId
DELETE /api/v1/assistant/conversations/:sessionId
```

Guest chat is supported where permitted. Conversation history endpoints require authentication.

## 🔐 Security Architecture

### Role-Based Access Control

CareSync uses three primary roles:

| Role | Permissions |
|---|---|
| Admin | Platform administration and management |
| Operator | Manage own professional profile, schedules, and appointments |
| Patient | Search specialists, book appointments, and manage personal records |

### Authentication Middleware

The backend verifies signed Better Auth JWT tokens and checks the current user record in MongoDB.

Protected requests must include:

```http
Authorization: Bearer YOUR_ACCESS_TOKEN
```

The authentication middleware:

- Validates JWT signatures.
- Verifies token claims.
- Retrieves the current database user.
- Checks account status.
- Rejects blocked users.
- Attaches authenticated user information to the request.

The authorization middleware restricts protected routes based on user roles.

### Additional Security Measures

- Backend-enforced role authorization.
- User ownership verification.
- Blocked-account protection.
- Protected payment operations.
- Secure environment variable configuration.
- Centralized error handling.
- Server-side payment verification.

## 🧪 Testing

Run the test suite:

```bash
npm test
```

Type-check the project:

```bash
npm run typecheck
```

Build the project:

```bash
npm run build
```

The test suite covers backend functionality across administrative analytics, payments, the AI assistant, reviews, and saved specialists.

## 🚀 Deployment

The backend is designed to run as a Node.js Express application.

Supported deployment options include:

- Vercel
- Render

### Production Environment Variables

Configure the following variables in your deployment provider:

- `NODE_ENV=production`
- `CLIENT_URL`
- `SERVER_URL`
- `MONGODB_URI`
- `DATABASE_NAME`
- `BETTER_AUTH_SECRET`
- `BETTER_AUTH_URL`
- `GROQ_API_KEY`
- `GROQ_MODEL`
- `SSL_STORE_ID`
- `SSL_STORE_PASSWORD`
- `SSL_IS_LIVE`

Only configure payment and AI credentials when those integrations are enabled.

### Deployment Checklist

- Configure all required environment variables.
- Verify MongoDB Atlas connectivity.
- Configure the frontend origin in CORS.
- Verify Better Auth token validation.
- Configure payment gateway callback URLs.
- Test payment verification.
- Verify API health endpoints.
- Test protected routes.
- Confirm dashboard API ownership checks.
- Verify production logs and error handling.

## 📌 Assignment Information

- **Assignment ID:** Assignment-10_CAT_0001
- **Project Name:** CareSync
- **Project Type:** Full-Stack Healthcare & Telehealth Platform
- **Backend Framework:** Express.js
- **Programming Language:** TypeScript
- **Database:** MongoDB Atlas
- **Authentication:** Better Auth JWT Verification
- **AI Provider:** Groq
- **Payment Gateway:** SSLCommerz

## 👨‍💻 Developer

**CareSync — Secure, Intelligent, and Accessible Healthcare.**

