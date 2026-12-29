// src/lib/api-response.ts — Consistent JSON response & error handling for Astro API routes
import { serializeDoc } from './serializers';

export class AppError extends Error {
  statusCode: number;
  extra: Record<string, unknown>;

  constructor(statusCode: number, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.extra = extra;
  }
}

export function jsonResponse(
  data: unknown,
  status = 200,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(serializeDoc(data)), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...headers,
    },
  });
}

export function errorResponse(
  statusCode: number,
  message: string,
  extra: Record<string, unknown> = {}
): Response {
  return jsonResponse({ error: message, detail: message, ...extra }, statusCode);
}

export async function readJsonBody(request: Request): Promise<Record<string, any>> {
  try {
    const text = await request.text();
    if (!text || !text.trim()) return {};
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export async function handleApi(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err: any) {
    if (err instanceof AppError) {
      return errorResponse(err.statusCode, err.message, err.extra);
    }
    if (err && typeof err.statusCode === 'number' && typeof err.message === 'string') {
      return errorResponse(err.statusCode, err.message, err.extra || {});
    }
    console.error('[MotoSheba API Error]', err);
    return errorResponse(500, 'Internal Server Error');
  }
}
