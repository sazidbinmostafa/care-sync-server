import PDFDocument from "pdfkit";

export type InvoicePdfData = {
  invoiceNumber: string;
  issuedAt: string;
  transactionId: string;
  provider: string;
  status: string;
  amount: number;
  currency: string;
  patientName: string;
  patientEmail: string;
  doctorName: string;
  doctorSpecialization: string;
  department: string;
  appointmentId: string;
  appointmentDate: string;
  appointmentTime: string;
  consultationType: string;
  paidAt: string;
};

function formatMoney(amount: number, currency: string): string {
  return `${currency || "BDT"} ${Number(amount || 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Renders a verified CareSync consultation payment invoice as a real PDF Buffer using PDFKit.
 * Only call this for server-verified paid transactions.
 */
export async function generateInvoicePdfBuffer(data: InvoicePdfData): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: 50,
      info: {
        Title: `CareSync Invoice ${data.invoiceNumber}`,
        Author: "CareSync Healthcare Platform",
        Subject: `Verified Payment Invoice for Appointment ${data.appointmentId}`,
      },
    });

    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const primary = "#0875F9";
    const navy = "#09265C";
    const teal = "#08BFAF";
    const muted = "#64748B";
    const border = "#DCE5F0";
    const surface = "#F5F9FF";
    const pageWidth = doc.page.width;
    const contentWidth = pageWidth - 100;

    // Header band
    doc.rect(0, 0, pageWidth, 118).fill(navy);
    doc.fillColor("#FFFFFF").font("Helvetica-Bold").fontSize(26).text("Care", 50, 38, { continued: true });
    doc.fillColor(teal).text("Sync");
    doc.fillColor("#CBD5E1").font("Helvetica").fontSize(10).text("Your Health. Our Priority.", 50, 72);

    doc.fillColor("#FFFFFF").font("Helvetica-Bold").fontSize(18).text("PAYMENT INVOICE", 340, 38, {
      align: "right",
      width: 205,
    });
    doc.fillColor("#93C5FD").font("Helvetica").fontSize(10).text(data.invoiceNumber, 340, 64, {
      align: "right",
      width: 205,
    });

    // Verified Paid badge
    doc.roundedRect(438, 82, 107, 20, 10).fill("#059669");
    doc.fillColor("#FFFFFF").font("Helvetica-Bold").fontSize(8.5).text("VERIFIED PAID", 438, 88, {
      align: "center",
      width: 107,
    });

    // Invoice metadata row
    let y = 148;
    doc.roundedRect(50, y, contentWidth, 64, 10).fillAndStroke(surface, border);

    const colW = contentWidth / 3;
    const metaItems = [
      { label: "TRANSACTION ID", value: data.transactionId || "N/A" },
      { label: "PAYMENT DATE", value: data.paidAt || data.issuedAt },
      { label: "PAYMENT METHOD", value: (data.provider || "SSLCommerz").toUpperCase() },
    ];
    metaItems.forEach((item, idx) => {
      const x = 66 + idx * colW;
      doc.fillColor(muted).font("Helvetica-Bold").fontSize(8).text(item.label, x, y + 16, { width: colW - 20 });
      doc.fillColor(navy).font("Helvetica-Bold").fontSize(10.5).text(item.value, x, y + 32, { width: colW - 20 });
    });

    // Parties section
    y += 88;
    const halfW = (contentWidth - 20) / 2;

    doc.fillColor(primary).font("Helvetica-Bold").fontSize(9).text("BILLED TO (PATIENT)", 50, y);
    doc.fillColor(navy).font("Helvetica-Bold").fontSize(12).text(data.patientName || "CareSync Patient", 50, y + 18, { width: halfW });
    doc.fillColor(muted).font("Helvetica").fontSize(10).text(data.patientEmail || "—", 50, y + 36, { width: halfW });

    const rightX = 50 + halfW + 20;
    doc.fillColor(primary).font("Helvetica-Bold").fontSize(9).text("CONSULTATION WITH", rightX, y);
    doc.fillColor(navy).font("Helvetica-Bold").fontSize(12).text(data.doctorName || "Specialist", rightX, y + 18, { width: halfW });
    doc.fillColor(muted).font("Helvetica").fontSize(10).text(
      `${data.doctorSpecialization || "Medical Consultation"}${data.department ? ` • ${data.department}` : ""}`,
      rightX,
      y + 36,
      { width: halfW },
    );

    // Appointment summary table
    y += 82;
    doc.rect(50, y, contentWidth, 30).fill(navy);
    doc.fillColor("#FFFFFF").font("Helvetica-Bold").fontSize(9);
    doc.text("DESCRIPTION", 64, y + 10, { width: 230 });
    doc.text("SCHEDULE", 295, y + 10, { width: 125 });
    doc.text("AMOUNT", 425, y + 10, { width: 105, align: "right" });

    y += 30;
    doc.rect(50, y, contentWidth, 58).fillAndStroke("#FFFFFF", border);
    doc.fillColor(navy).font("Helvetica-Bold").fontSize(10.5).text(
      `Medical Consultation (${data.consultationType || "in-person"})`,
      64,
      y + 14,
      { width: 225 },
    );
    doc.fillColor(muted).font("Helvetica").fontSize(8.5).text(
      `Appointment ID: ${data.appointmentId}`,
      64,
      y + 32,
      { width: 225 },
    );
    doc.fillColor(navy).font("Helvetica").fontSize(9.5).text(
      `${data.appointmentDate || "—"}\n${data.appointmentTime || "—"}`,
      295,
      y + 16,
      { width: 120 },
    );
    doc.fillColor(navy).font("Helvetica-Bold").fontSize(11).text(
      formatMoney(data.amount, data.currency),
      425,
      y + 20,
      { width: 105, align: "right" },
    );

    // Totals box
    y += 82;
    const totalBoxX = pageWidth - 50 - 230;
    doc.roundedRect(totalBoxX, y, 230, 82, 10).fillAndStroke(surface, border);
    doc.fillColor(muted).font("Helvetica").fontSize(9.5).text("Subtotal", totalBoxX + 16, y + 16);
    doc.fillColor(navy).font("Helvetica").fontSize(9.5).text(formatMoney(data.amount, data.currency), totalBoxX + 110, y + 16, {
      width: 104,
      align: "right",
    });
    doc.moveTo(totalBoxX + 16, y + 38).lineTo(totalBoxX + 214, y + 38).strokeColor(border).stroke();
    doc.fillColor(navy).font("Helvetica-Bold").fontSize(12).text("Total Paid", totalBoxX + 16, y + 50);
    doc.fillColor(primary).font("Helvetica-Bold").fontSize(13).text(formatMoney(data.amount, data.currency), totalBoxX + 100, y + 50, {
      width: 114,
      align: "right",
    });

    // Verification note
    y += 116;
    doc.roundedRect(50, y, contentWidth, 66, 8).fillAndStroke("#ECFDF5", "#A7F3D0");
    doc.fillColor("#065F46").font("Helvetica-Bold").fontSize(9.5).text("Server-Verified Payment Confirmation", 66, y + 14);
    doc.fillColor("#047857").font("Helvetica").fontSize(9).text(
      "This PDF invoice was generated by the CareSync backend exclusively after server-side payment verification. No medical prescription is included on this document.",
      66,
      y + 30,
      { width: contentWidth - 32, lineGap: 3 },
    );

    // Footer
    const footerY = doc.page.height - 70;
    doc.moveTo(50, footerY).lineTo(pageWidth - 50, footerY).strokeColor(border).stroke();
    doc.fillColor(muted).font("Helvetica").fontSize(8.5).text(
      `Issued on ${data.issuedAt}  •  CareSync Healthcare Platform  •  support@caresync.health`,
      50,
      footerY + 12,
      { width: contentWidth, align: "center" },
    );

    doc.end();
  });
}
