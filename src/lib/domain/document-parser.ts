// src/lib/domain/document-parser.ts — Bilingual (EN + Bengali) BRTA vehicle document OCR parser
import { AppError } from '../api-response';

export const MAX_OCR_TEXT_LENGTH = 50_000;

export const DOCUMENT_TYPES: Record<string, string[]> = {
  registration_certificate: ['registrationNo', 'chassisNo', 'ownerName'],
  tax_token: ['registrationNo', 'expiryDate'],
  fitness_certificate: ['registrationNo', 'expiryDate'],
};

const BENGALI_DIGITS: Record<string, string> = {
  '০': '0',
  '১': '1',
  '২': '2',
  '৩': '3',
  '৪': '4',
  '৫': '5',
  '৬': '6',
  '৭': '7',
  '৮': '8',
  '৯': '9',
};

export function normalizeOcrText(raw: string): string {
  const nfkc = String(raw ?? '').normalize('NFKC');
  return nfkc.replace(/[০-৯]/g, (ch) => BENGALI_DIGITS[ch] ?? ch);
}

function validIsoDate(raw: string): string | null {
  const s = raw.trim().replace(/\//g, '-');
  let y = 0;
  let mo = 0;
  let d = 0;
  const m1 = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  const m2 = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(s);
  if (m1) {
    y = Number(m1[1]);
    mo = Number(m1[2]);
    d = Number(m1[3]);
  } else if (m2) {
    d = Number(m2[1]);
    mo = Number(m2[2]);
    y = Number(m2[3]);
  } else {
    return null;
  }
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function extractCandidates(text: string, patterns: RegExp[]): string[] {
  const found: string[] = [];
  for (const pat of patterns) {
    const flags = pat.flags.includes('g') ? pat.flags : `${pat.flags}g`;
    const re = new RegExp(pat.source, flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const val = (m[1] ?? m[0] ?? '').trim();
      if (val && !found.includes(val)) {
        found.push(val);
      }
    }
  }
  return found;
}

export function parseVehicleDocument(documentType: string, rawText: string) {
  const text = normalizeOcrText(rawText);
  const required = DOCUMENT_TYPES[documentType] ?? ['registrationNo'];

  const regCands = extractCandidates(text, [
    /(?:registration(?:\s*no\.?|\s*number)?|reg(?:\s*no\.?)?|রেজিস্ট্রেশন(?:\s*নং)?)\s*[:\-][ \t]*([A-Za-z0-9\- ]{5,35})/im,
    /\b((?:DHAKA|CHATTOGRAM|CHITTAGONG|SYLHET|KHULNA|RAJSHAHI)[ \t]+METRO[\- ]+[A-Z]{1,3}[\- ]+\d{2}[\- ]+\d{4})\b/im,
  ]);
  const chassisCands = extractCandidates(text, [
    /(?:chassis(?:\s*no\.?|\s*number)?|vin|চ্যাসিস(?:\s*নং)?)\s*[:\-]\s*([A-Z0-9\-]{8,25})/im,
  ]);
  const ownerCands = extractCandidates(text, [
    /(?:owner(?:\s*name)?|name\s*of\s*owner|মালিকের\s*নাম)\s*[:\-]\s*([^\n\r,;]{2,80})/im,
  ]);
  const issueRaw = extractCandidates(text, [
    /(?:issue\s*date|issued\s*on|ইস্যু\s*তারিখ)\s*[:\-]\s*(\d{1,4}[-/]\d{1,2}[-/]\d{1,4})/im,
  ]);
  const expiryRaw = extractCandidates(text, [
    /(?:expiry\s*date|valid\s*(?:upto|until|till)|মেয়াদ\s*উত্তীর্ণ)\s*[:\-]\s*(\d{1,4}[-/]\d{1,2}[-/]\d{1,4})/im,
  ]);

  const issueCands = issueRaw.map(validIsoDate).filter((v): v is string => Boolean(v));
  const expiryCands = expiryRaw.map(validIsoDate).filter((v): v is string => Boolean(v));

  const fieldMap: Record<string, string[]> = {
    registrationNo: regCands.map((c) => c.toUpperCase()),
    chassisNo: chassisCands.map((c) => c.toUpperCase()),
    ownerName: ownerCands,
    issueDate: issueCands,
    expiryDate: expiryCands,
  };

  const extracted: Record<string, string | null> = {};
  const flags: Array<Record<string, any>> = [];

  for (const [fld, cands] of Object.entries(fieldMap)) {
    const unique = [...new Set(cands)];
    if (unique.length === 1) {
      extracted[fld] = unique[0];
    } else if (unique.length > 1) {
      extracted[fld] = unique[0];
      flags.push({
        code: `AMBIGUOUS_${fld}`,
        severity: 'medium',
        label: 'For human review',
        message: `Multiple conflicting values detected for ${fld}: ${unique.slice(0, 3).join(', ')}`,
      });
    } else {
      extracted[fld] = null;
      if (required.includes(fld)) {
        flags.push({
          code: `UNREADABLE_${fld}`,
          severity: 'medium',
          label: 'For human review',
          message: `Required field '${fld}' could not be reliably extracted from OCR text.`,
        });
      }
    }
  }

  return {
    documentType,
    source: 'tesseract_browser',
    extracted,
    flags,
  };
}

export function extractScannedDocument(body: Record<string, any>) {
  const docType = String(body.documentType ?? '').trim();
  if (!Object.prototype.hasOwnProperty.call(DOCUMENT_TYPES, docType)) {
    throw new AppError(
      400,
      `Unsupported documentType. Allowed: ${Object.keys(DOCUMENT_TYPES).join(', ')}`
    );
  }
  if (body.consent !== true) {
    throw new AppError(400, 'Explicit user consent (consent: true) is required for OCR extraction');
  }
  const ocrText = body.ocrText;
  if (typeof ocrText !== 'string') {
    throw new AppError(400, 'ocrText must be a string');
  }
  if (ocrText.length > MAX_OCR_TEXT_LENGTH) {
    throw new AppError(413, `ocrText exceeds maximum allowed length of ${MAX_OCR_TEXT_LENGTH} characters`);
  }
  if (!/[A-Za-z0-9\u0980-\u09FF]/.test(ocrText)) {
    throw new AppError(422, 'ocrText contains no readable alphanumeric or Bengali characters');
  }
  return parseVehicleDocument(docType, ocrText);
}
