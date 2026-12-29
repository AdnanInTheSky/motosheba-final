// src/lib/file-validation.ts — Attachment & data-URI validation (PDF, JPEG, PNG, WEBP, max 5MB)
import { utcNow } from './serializers';

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

const ALLOWED_EXTENSIONS = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.webp']);
const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
const DATA_URL_RE = /^data:([a-z0-9.+/-]+);base64,/i;

function getExt(name: string): string {
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx).toLowerCase() : '';
}

export function validateAttachment(doc: unknown): { ok: true; document: Record<string, any> } | { ok: false; error: string } {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { ok: false, error: 'Invalid document object' };
  }
  const raw = doc as Record<string, any>;
  const name = String(raw.name ?? raw.fileName ?? '').trim().slice(0, 180);
  if (!name) {
    return { ok: false, error: 'Document file name is required' };
  }

  const ext = getExt(name);
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      error: `Unsupported file extension (${ext || 'none'}). Allowed: ${[...ALLOWED_EXTENSIONS].sort().join(', ')}`,
    };
  }

  const mime = String(raw.mimeType ?? raw.type ?? '').trim().toLowerCase();
  if (mime && !ALLOWED_MIME_TYPES.has(mime)) {
    return {
      ok: false,
      error: `Unsupported MIME type (${mime}). Allowed: PDF, JPEG, PNG, WEBP`,
    };
  }

  const url = String(raw.url ?? raw.dataUrl ?? '').trim();
  if (url) {
    const isHttp = url.startsWith('http://') || url.startsWith('https://');
    const isLocal = url.startsWith('/uploads/');
    const isData = url.startsWith('data:');
    if (!isHttp && !isLocal && !isData) {
      return { ok: false, error: 'Invalid document URL or data URI' };
    }
    if (isData) {
      const match = DATA_URL_RE.exec(url);
      if (!match || !ALLOWED_MIME_TYPES.has(match[1].toLowerCase())) {
        return { ok: false, error: 'Data URI MIME type is not allowed' };
      }
      const b64Part = url.includes(',') ? url.split(',', 2)[1] : '';
      const approxBytes = Math.floor((b64Part.length * 3) / 4);
      if (approxBytes > MAX_FILE_BYTES) {
        return { ok: false, error: 'Uploaded file exceeds 5 MB limit' };
      }
    }
  }

  const rawSize = raw.sizeBytes ?? raw.size ?? 0;
  const sizeBytes = Number.isFinite(Number(rawSize)) ? Math.trunc(Number(rawSize)) : 0;
  if (sizeBytes < 0 || sizeBytes > MAX_FILE_BYTES) {
    return { ok: false, error: 'File size exceeds 5 MB maximum limit' };
  }

  return {
    ok: true,
    document: {
      name,
      docType: String(raw.docType ?? raw.category ?? 'supporting_document').trim().slice(0, 80),
      mimeType: mime || (ext === '.pdf' ? 'application/pdf' : `image/${ext.replace(/^\./, '')}`),
      sizeBytes,
      url: url.slice(0, 200_000),
      uploadedAt: utcNow(),
      verificationStatus: 'pending_verification',
      verifiedBy: null,
      verifiedAt: null,
    },
  };
}

export function validateAttachmentList(
  items: unknown,
  maxCount = 10
): { ok: true; documents: Record<string, any>[] } | { ok: false; error: string } {
  if (!items) return { ok: true, documents: [] };
  if (!Array.isArray(items)) return { ok: false, error: 'documents must be an array' };
  if (items.length > maxCount) {
    return { ok: false, error: `Maximum ${maxCount} documents allowed per submission` };
  }

  const validated: Record<string, any>[] = [];
  for (const raw of items) {
    const res = validateAttachment(raw);
    if (!res.ok) return res;
    validated.push(res.document);
  }
  return { ok: true, documents: validated };
}
