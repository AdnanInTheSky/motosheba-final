// src/lib/domain/workshop-helpers.ts — Shared helpers for Workshop & B2B Wholesale API routes
import crypto from 'node:crypto';

export const REPAIR_ORDER_STAGES = [
  'Pending',
  'Checked In',
  'Diagnostics',
  'Waiting Approval',
  'In Repair',
  'Parts Ordered',
  'Quality Check',
  'Ready for Pickup',
  'Delivered',
] as const;

export type RepairOrderStage = (typeof REPAIR_ORDER_STAGES)[number];

export function sanitizeOrderForCustomer(order: Record<string, any>): Record<string, any> {
  const cleaned = { ...order };
  delete cleaned.internalNotes;
  return cleaned;
}

export function formatUtcYyyyMmDd(dt: Date): string {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

export function formatUtcDateDash(dt: Date): string {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function randomHex(bytes: number): string {
  return crypto.randomBytes(bytes).toString('hex').toUpperCase();
}

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
