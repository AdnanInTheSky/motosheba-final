// src/lib/serializers.ts — MongoDB ObjectId & ISO date serialization helpers
import { ObjectId } from 'mongodb';

export function toObjectId(val: unknown): ObjectId | null {
  if (val == null) return null;
  if (val instanceof ObjectId) return val;
  if (typeof val === 'string' && val.length === 24 && ObjectId.isValid(val)) {
    return new ObjectId(val);
  }
  return null;
}

export function utcNow(): Date {
  return new Date();
}

export function formatIso(dt: Date): string {
  return dt.toISOString();
}

export function serializeDoc<T = unknown>(value: T): any {
  if (value === null || value === undefined) return value;
  if (value instanceof ObjectId) return value.toHexString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => serializeDoc(item));
  if (typeof value === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = serializeDoc(v);
    }
    return out;
  }
  return value;
}
