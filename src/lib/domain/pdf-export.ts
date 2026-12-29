// src/lib/domain/pdf-export.ts — Pure-JS A4 PDF generator for 150-point inspection reports (pdf-lib)
import { PDFDocument, StandardFonts, rgb, type PDFPage, type PDFFont } from 'pdf-lib';
import { REPORT_DISCLAIMER } from './template-150';

function safeAscii(val: unknown, maxLen = 120): string {
  return String(val ?? '')
    .replace(/—/g, '-')
    .replace(/–/g, '-')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export async function generateInspectionPdfBytes(params: {
  inspection: Record<string, any>;
  vehicle: Record<string, any>;
  history?: Record<string, any> | null;
  reportMeta?: Record<string, any> | null;
}): Promise<Uint8Array> {
  const { inspection, vehicle, history, reportMeta } = params;
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(`MotoSheba 150-Point Inspection - ${safeAscii(inspection.referenceCode, 40)}`);
  pdfDoc.setAuthor('MotoSheba');

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = 595.28; // A4
  const pageHeight = 841.89;
  const margin = 42;
  let page: PDFPage = pdfDoc.addPage([pageWidth, pageHeight]);
  let y = pageHeight - margin;

  const ensureSpace = (needed: number) => {
    if (y - needed < margin + 12) {
      page = pdfDoc.addPage([pageWidth, pageHeight]);
      y = pageHeight - margin;
    }
  };

  const drawText = (
    text: string,
    x: number,
    size = 9,
    font: PDFFont = fontRegular,
    color = rgb(0.06, 0.09, 0.16)
  ) => {
    page.drawText(safeAscii(text, 140), { x, y, size, font, color });
  };

  // Header
  drawText('MotoSheba - 150-Point Digital Vehicle Inspection Report', margin, 15, fontBold);
  y -= 18;
  drawText(
    `Reference: ${inspection.referenceCode || 'N/A'}  |  Report ID: ${reportMeta?.reportId || 'N/A'}  |  Date: ${inspection.inspectionDate || 'N/A'}`,
    margin,
    9,
    fontRegular,
    rgb(0.3, 0.35, 0.43)
  );
  y -= 18;

  // Vehicle info box
  const vehRows: Array<[string, string]> = [
    ['Vehicle', `${vehicle.year || ''} ${vehicle.make || ''} ${vehicle.model || ''}`.trim()],
    ['Registration No.', String(vehicle.registrationNumber || 'N/A')],
    ['Chassis No.', String(vehicle.chassisNo || 'N/A')],
    ['Odometer', `${Number(inspection.mileageKm ?? vehicle.mileageKm ?? 0).toLocaleString('en-US')} km`],
    ['Inspector', `${inspection.inspectorName || 'N/A'} (${inspection.inspectorOrganization || 'MotoSheba'})`],
  ];
  for (const [k, v] of vehRows) {
    ensureSpace(16);
    page.drawRectangle({
      x: margin,
      y: y - 4,
      width: 120,
      height: 15,
      color: rgb(0.95, 0.96, 0.98),
      borderColor: rgb(0.8, 0.84, 0.88),
      borderWidth: 0.5,
    });
    page.drawRectangle({
      x: margin + 120,
      y: y - 4,
      width: pageWidth - margin * 2 - 120,
      height: 15,
      borderColor: rgb(0.8, 0.84, 0.88),
      borderWidth: 0.5,
    });
    drawText(k, margin + 5, 8.5, fontBold);
    drawText(v, margin + 126, 8.5, fontRegular);
    y -= 15;
  }
  y -= 10;

  // KPI strip
  const summary = inspection.summary || {};
  ensureSpace(34);
  const kpiHeaders = ['Completion', 'Pass Rate', 'Passed', 'Minor', 'Major', 'Uninspected'];
  const kpiVals = [
    `${summary.completionPercentage ?? 0}%`,
    `${summary.passRateAmongInspected ?? 0}%`,
    String(summary.passedCount ?? 0),
    String(summary.minorIssueCount ?? 0),
    String(summary.majorIssueCount ?? 0),
    String(summary.notInspectedCount ?? 0),
  ];
  const colW = (pageWidth - margin * 2) / 6;
  page.drawRectangle({
    x: margin,
    y: y - 4,
    width: pageWidth - margin * 2,
    height: 16,
    color: rgb(0.06, 0.09, 0.16),
  });
  for (let i = 0; i < 6; i++) {
    drawText(kpiHeaders[i], margin + i * colW + 6, 8, fontBold, rgb(1, 1, 1));
  }
  y -= 16;
  page.drawRectangle({
    x: margin,
    y: y - 4,
    width: pageWidth - margin * 2,
    height: 16,
    borderColor: rgb(0.8, 0.84, 0.88),
    borderWidth: 0.5,
  });
  for (let i = 0; i < 6; i++) {
    drawText(kpiVals[i], margin + i * colW + 6, 8.5, fontBold);
  }
  y -= 22;

  // Category Breakdown
  ensureSpace(30);
  drawText('Category Breakdown (12 Categories / 150 Points)', margin, 11, fontBold);
  y -= 16;
  page.drawRectangle({
    x: margin,
    y: y - 4,
    width: pageWidth - margin * 2,
    height: 15,
    color: rgb(0.12, 0.16, 0.23),
  });
  drawText('Category', margin + 5, 8, fontBold, rgb(1, 1, 1));
  drawText('Tot', margin + 230, 8, fontBold, rgb(1, 1, 1));
  drawText('Pass', margin + 265, 8, fontBold, rgb(1, 1, 1));
  drawText('Minor', margin + 305, 8, fontBold, rgb(1, 1, 1));
  drawText('Major', margin + 350, 8, fontBold, rgb(1, 1, 1));
  drawText('N/A', margin + 395, 8, fontBold, rgb(1, 1, 1));
  drawText('Uninsp', margin + 435, 8, fontBold, rgb(1, 1, 1));
  y -= 15;

  for (const c of summary.categoryBreakdown || []) {
    ensureSpace(14);
    drawText(String(c.name || ''), margin + 5, 8);
    drawText(String(c.total ?? 0), margin + 230, 8);
    drawText(String(c.passed ?? 0), margin + 265, 8);
    drawText(String(c.minor ?? 0), margin + 305, 8);
    drawText(String(c.major ?? 0), margin + 350, 8);
    drawText(String(c.na ?? 0), margin + 395, 8);
    drawText(String(c.notInspected ?? 0), margin + 435, 8);
    y -= 13;
  }
  y -= 10;

  // Critical findings
  const crit: Array<Record<string, any>> = summary.criticalFindings || [];
  ensureSpace(26);
  drawText(`Critical & Major Findings (${crit.length})`, margin, 11, fontBold);
  y -= 15;
  if (crit.length === 0) {
    drawText('No critical or major issues recorded.', margin + 4, 8.5);
    y -= 14;
  } else {
    for (const f of crit.slice(0, 30)) {
      ensureSpace(14);
      const note = f.notes ? ` (${safeAscii(f.notes, 50)})` : '';
      drawText(`- [${f.itemId}] ${safeAscii(f.label, 52)} - ${f.status}${note}`, margin + 4, 8);
      y -= 12.5;
    }
  }
  y -= 10;

  // Full 150-Point Checklist Details
  ensureSpace(30);
  drawText('Full 150-Point Checklist Details', margin, 11, fontBold);
  y -= 15;
  for (const r of (inspection.responses || []).slice(0, 150)) {
    ensureSpace(13);
    drawText(String(r.itemId || ''), margin + 2, 7.5, fontBold);
    drawText(safeAscii(r.label, 48), margin + 50, 7.5);
    drawText(String(r.status || ''), margin + 295, 7.5);
    drawText(safeAscii(r.notes, 42), margin + 375, 7.5, fontRegular, rgb(0.35, 0.4, 0.48));
    y -= 11.5;
  }
  y -= 10;

  if (history) {
    ensureSpace(28);
    drawText('Integrated Vehicle History Summary', margin, 11, fontBold);
    y -= 14;
    const srCount = (history.serviceRecords || []).length;
    const prevCount = (history.previousDigitalInspections || []).length;
    drawText(
      `Verified/Recorded Service Entries: ${srCount}  |  Previous Digital Inspections: ${prevCount}`,
      margin,
      8.5
    );
    y -= 14;
  }

  ensureSpace(24);
  drawText(REPORT_DISCLAIMER.slice(0, 110), margin, 7.5, fontRegular, rgb(0.4, 0.45, 0.52));
  y -= 10;
  drawText(REPORT_DISCLAIMER.slice(110), margin, 7.5, fontRegular, rgb(0.4, 0.45, 0.52));

  return pdfDoc.save();
}
