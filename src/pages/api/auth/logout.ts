import type { APIRoute } from 'astro';
import { jsonResponse } from '../../../lib/api-response';
import { buildClearAuthCookieHeader } from '../../../lib/auth';

export const POST: APIRoute = async () =>
  jsonResponse({ ok: true }, 200, { 'Set-Cookie': buildClearAuthCookieHeader() });
