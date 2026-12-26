
# CareSync Server - OpenCode Instructions

## Project Overview
CareSync is a healthcare specialist discovery and appointment booking platform.

## Technology Stack
- Node.js
- Express.js
- TypeScript
- MongoDB Native Driver
- Better Auth
- SSLCommerz
- Google Gemini
- PDFKit

## Architecture
- Use a modular backend architecture.
- API prefix: /api/v1
- Keep HTTP handling in controllers.
- Keep business logic in services.
- Keep MongoDB operations in models.
- Keep route definitions in routes.
- Keep external integrations inside src/integrations.

## Mandatory Module Convention
Every business module must contain exactly these four primary files:

1. <module>.routes.ts
2. <module>.controller.ts
3. <module>.model.ts
4. <module>.service.ts

Do not create separate clinics or prescriptions modules.

## Coding Rules
- Use TypeScript only.
- Use strict TypeScript.
- Use the MongoDB Native Driver, not Mongoose.
- Use async/await.
- Keep controllers focused on HTTP request and response handling.
- Keep business logic inside services.
- Keep database queries inside models.
- Use centralized error handling.
- Validate incoming requests.
- Use environment variables for credentials.
- Do not install dependencies without approval.

## Authentication and Authorization
- Use Better Auth for authentication.
- Verify API JWTs in Express middleware.
- Do not confuse Better Auth session tokens with JWTs.
- Support patient, operator, and admin roles.
- Enforce resource ownership and role permissions.
- Derive user identity from verified authentication.
- Never trust user IDs or roles submitted by clients.
- Check blocked account status on protected operations.

## Appointment Rules
- Only approved and active doctors can receive bookings.
- Prevent double booking through atomic slot updates.
- Hold slots temporarily during checkout.
- Verify payment on the server before confirming appointments.
- Handle repeated payment callbacks idempotently.
- Release held slots when payments fail, are cancelled, or expire.

## Payment and Invoice Rules
- Use SSLCommerz as the primary payment provider.
- Never trust browser redirects as proof of payment.
- Verify transactions with the payment provider.
- Generate PDF invoices using PDFKit after verified successful payment.
- Store invoice metadata with the payment record.
- Allow patients to access only their own invoices.
- Do not implement prescriptions.

## Database Collections
- users
- sessions and other Better Auth collections as configured
- accounts and verification collections as configured
- doctorProfiles
- departments
- slots
- appointments
- payments
- reviews
- aiConversations

Do not introduce clinics or prescriptions collections.

## Workflow
- Inspect existing code before making changes.
- Explain the implementation plan before major changes.
- Do not change the established architecture without approval.
- Run TypeScript checks and available tests after changes.
- Never expose environment variables, secrets, or credentials.
