import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { generateInvoicePdfBuffer } from "../src/integrations/pdf-invoice.ts";
import { assistantService } from "../src/modules/assistant/assistant.service.ts";
import { paymentService } from "../src/modules/payments/payment.service.ts";
import { AppError } from "../src/utils/app-error.ts";

describe("PDFKit invoices and payment/assistant service checks", () => {
  it("generates a real PDF buffer using PDFKit with valid %PDF header", async () => {
    const buffer = await generateInvoicePdfBuffer({
      invoiceNumber: "INV-TEST-001",
      issuedAt: "Dec 31, 2026",
      transactionId: "CS-TEST-TX-001",
      provider: "sslcommerz",
      status: "paid",
      amount: 1500,
      currency: "BDT",
      patientName: "Test Patient",
      patientEmail: "patient@example.com",
      doctorName: "Dr. Sample Specialist",
      doctorSpecialization: "Cardiologist",
      department: "Cardiology",
      appointmentId: "appt-test-001",
      appointmentDate: "2027-01-10",
      appointmentTime: "10:00 - 10:30",
      consultationType: "in-person",
      paidAt: "Dec 31, 2026, 10:00 AM",
    });

    assert.ok(Buffer.isBuffer(buffer), "Expected PDF output to be a Buffer");
    assert.ok(buffer.length > 1000, "Expected non-trivial PDF size");
    assert.equal(buffer.subarray(0, 5).toString("ascii"), "%PDF-");
  });

  it("reports pdfInvoiceGenerationEnabled=true from payment gateway status", () => {
    const status = paymentService.getGatewayStatus();
    assert.equal(status.provider, "sslcommerz");
    assert.equal(status.pdfInvoiceGenerationEnabled, true);
    assert.equal(status.currency, "BDT");
    assert.equal(typeof status.gatewayConfigured, "boolean");
  });

  it("rejects non-patient payment initiation with 403", async () => {
    await assert.rejects(
      () =>
        paymentService.initiatePayment(
          { id: "user-1", role: "operator" },
          { appointmentId: "507f1f77bcf86cd799439011" },
        ),
      (err: unknown) => err instanceof AppError && err.statusCode === 403,
    );
  });

  it("validates assistant chat input and returns 400 for empty messages", async () => {
    await assert.rejects(
      () => assistantService.chat(undefined, { message: "   " }),
      (err: unknown) => err instanceof AppError && err.statusCode === 400,
    );
  });

  it("reports assistant configuration status cleanly", () => {
    const status = assistantService.getStatus();
    assert.equal(status.provider, "gemini");
    assert.equal(typeof status.configured, "boolean");
    assert.equal(typeof status.model, "string");
  });
});
