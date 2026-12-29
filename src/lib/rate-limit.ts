// src/lib/rate-limit.ts — In-memory sliding window rate limiter
import { AppError } from './api-response';

const buckets = new Map<string, number[]>();

export function checkRateLimit(
  key: string,
  windowMs = 60_000,
  maxRequests = 30
): { allowed: boolean; remaining: number; retryAfterSec: number } {
  const now = Date.now();
  const cutoff = now - windowMs;
  const arr = (buckets.get(key) ?? []).filter((t) => t > cutoff);
  if (arr.length >= maxRequests) {
    buckets.set(key, arr);
    const retryAfterSec = Math.max(1, Math.ceil((arr[0] + windowMs - now) / 1000));
    return { allowed: false, remaining: 0, retryAfterSec };
  }
  arr.push(now);
  buckets.set(key, arr);
  return { allowed: true, remaining: maxRequests - arr.length, retryAfterSec: 0 };
}

export function enforceRateLimit(
  request: Request,
  scope: string,
  windowMs = 60_000,
  maxRequests = 30
): void {
  const fwd = request.headers.get('x-forwarded-for') ?? '';
  const ip = fwd ? fwd.split(',')[0].trim() : request.headers.get('x-real-ip') || 'local';
  const result = checkRateLimit(`${scope}:${ip}`, windowMs, maxRequests);
  if (!result.allowed) {
    throw new AppError(429, `Too many requests. Please retry in ${result.retryAfterSec}s.`, {
      retryAfterSec: result.retryAfterSec,
    });
  }
}
