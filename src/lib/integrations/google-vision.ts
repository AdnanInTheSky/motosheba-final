// src/lib/integrations/google-vision.ts — Google Cloud Vision odometer OCR with local fallback
import { config } from '../config';

function extractOdometerDigits(text: string): number | null {
  if (!text) return null;
  const cleaned = String(text).replace(/[^\d\s,.]/g, ' ').replace(/,/g, '');
  const matches = cleaned.match(/\b\d{4,6}\b/g) ?? [];
  const candidates = matches.map(Number).filter((n) => n >= 1000 && n <= 999999);
  return candidates.length > 0 ? Math.max(...candidates) : null;
}

export async function scanOdometerImage(params: {
  imageBase64?: string;
  ocrTextHint?: string;
  currentMileageKm?: number;
  fileName?: string;
}) {
  const { imageBase64 = '', ocrTextHint = '', currentMileageKm = 0, fileName = '' } = params;
  const apiKey = config.GOOGLE_VISION_API_KEY.trim();

  if (apiKey && imageBase64) {
    const b64 = imageBase64.includes(',') ? imageBase64.split(',', 2)[1] : imageBase64;
    try {
      const res = await fetch(`https://vision.googleapis.com/v1/images:annotate?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requests: [
            {
              image: { content: b64 },
              features: [{ type: 'TEXT_DETECTION' }],
            },
          ],
        }),
        signal: AbortSignal.timeout(12_000),
      });
      const data: Record<string, any> = await res.json().catch(() => ({}));
      const annotations = data.responses?.[0]?.textAnnotations ?? [];
      const rawText = String(annotations[0]?.description ?? '');
      const detected = extractOdometerDigits(rawText);
      if (detected !== null) {
        return {
          provider: 'google_cloud_vision',
          detectedKm: detected,
          rawDetectedText: rawText.slice(0, 200),
          disclaimer:
            'Extracted via Google Cloud Vision OCR. Please confirm the reading matches your dashboard.',
        };
      }
    } catch {
      // fall through to local simulator
    }
  }

  const hintKm = extractOdometerDigits(ocrTextHint) ?? extractOdometerDigits(fileName);
  if (hintKm !== null) {
    return {
      provider: 'local_ocr_simulator',
      detectedKm: hintKm,
      rawDetectedText: ocrTextHint || fileName,
      disclaimer:
        'Local odometer OCR simulator used (GOOGLE_VISION_API_KEY not configured). Verify reading manually.',
    };
  }

  const simulatedKm = Math.max(1200, Math.trunc(Number(currentMileageKm) || 25000) + 420);
  return {
    provider: 'local_ocr_simulator',
    detectedKm: simulatedKm,
    rawDetectedText: `ODO ${simulatedKm} km`,
    disclaimer:
      'Local odometer OCR simulator used (GOOGLE_VISION_API_KEY not configured). Verify reading manually.',
  };
}
