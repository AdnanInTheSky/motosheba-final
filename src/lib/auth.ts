// src/lib/auth.ts — Password hashing, HS256 JWT, HttpOnly cookies, RBAC & audit logging
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { Db, ObjectId } from 'mongodb';
import { config } from './config';
import { AppError } from './api-response';
import { toObjectId, utcNow } from './serializers';

export const COOKIE_NAME = 'ms_token';
export const TOKEN_MAX_AGE_SECONDS = 7 * 24 * 60 * 60; // 7 days
export const JWT_ALGORITHM = 'HS256';
export const VALID_ROLES = ['buyer', 'seller', 'dealer', 'garage', 'mechanic', 'provider', 'admin'] as const;

export interface AuthUser {
  id: string;
  _id: ObjectId;
  email: string;
  name: string;
  phone: string;
  role: string;
  verified: boolean;
  status: string;
}

export interface SessionClaims {
  id: string;
  email: string;
  name: string;
  role: string;
}

export function hashPassword(plain: string): string {
  const salt = bcrypt.genSaltSync(10);
  return bcrypt.hashSync(String(plain), salt);
}

export function verifyPassword(plain: string, hashed: string | null | undefined): boolean {
  if (!hashed) return false;
  try {
    return bcrypt.compareSync(String(plain), String(hashed));
  } catch {
    return false;
  }
}

export function signToken(user: Record<string, any>): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = {
    sub: String(user._id ?? user.id ?? ''),
    email: user.email ?? '',
    name: user.name ?? '',
    role: user.role ?? 'buyer',
    iat: nowSec,
    exp: nowSec + TOKEN_MAX_AGE_SECONDS,
  };
  return jwt.sign(payload, config.JWT_SECRET, { algorithm: JWT_ALGORITHM });
}

export function decodeToken(token: string): SessionClaims | null {
  try {
    const decoded = jwt.verify(token, config.JWT_SECRET, { algorithms: [JWT_ALGORITHM] }) as jwt.JwtPayload;
    return {
      id: String(decoded.sub ?? ''),
      email: String(decoded.email ?? ''),
      name: String(decoded.name ?? ''),
      role: String(decoded.role ?? 'buyer'),
    };
  } catch {
    return null;
  }
}

function parseCookieHeader(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

export function extractTokenFromRequest(request: Request): string | null {
  const cookies = parseCookieHeader(request.headers.get('cookie'));
  const rawCookie = cookies[COOKIE_NAME];
  if (rawCookie) {
    try {
      return decodeURIComponent(rawCookie);
    } catch {
      return rawCookie;
    }
  }
  const authHeader = request.headers.get('authorization') ?? '';
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  return null;
}

export function buildAuthCookieHeader(token: string): string {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${TOKEN_MAX_AGE_SECONDS}`,
  ];
  if (config.isProduction) parts.push('Secure');
  return parts.join('; ');
}

export function buildClearAuthCookieHeader(): string {
  const parts = [
    `${COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (config.isProduction) parts.push('Secure');
  return parts.join('; ');
}

export function getOptionalSession(request: Request): SessionClaims | null {
  const token = extractTokenFromRequest(request);
  if (!token) return null;
  return decodeToken(token);
}

export async function getOptionalUser(request: Request, db: Db): Promise<AuthUser | null> {
  const session = getOptionalSession(request);
  if (!session) return null;
  const oid = toObjectId(session.id);
  if (!oid) return null;
  const dbUser = await db.collection('users').findOne({ _id: oid }, { projection: { passwordHash: 0 } });
  if (!dbUser || dbUser.status === 'suspended') return null;
  return {
    id: dbUser._id.toHexString(),
    _id: dbUser._id,
    email: String(dbUser.email ?? ''),
    name: String(dbUser.name ?? ''),
    phone: String(dbUser.phone ?? ''),
    role: String(dbUser.role ?? 'buyer'),
    verified: Boolean(dbUser.verified),
    status: String(dbUser.status ?? 'active'),
  };
}

export async function requireAuth(request: Request, db: Db): Promise<AuthUser> {
  const session = getOptionalSession(request);
  if (!session) {
    throw new AppError(401, 'Authentication required');
  }
  const oid = toObjectId(session.id);
  if (!oid) {
    throw new AppError(401, 'Authentication required');
  }
  const dbUser = await db.collection('users').findOne({ _id: oid }, { projection: { passwordHash: 0 } });
  if (!dbUser || dbUser.status === 'suspended') {
    throw new AppError(403, 'Account inactive or suspended');
  }
  return {
    id: dbUser._id.toHexString(),
    _id: dbUser._id,
    email: String(dbUser.email ?? ''),
    name: String(dbUser.name ?? ''),
    phone: String(dbUser.phone ?? ''),
    role: String(dbUser.role ?? 'buyer'),
    verified: Boolean(dbUser.verified),
    status: String(dbUser.status ?? 'active'),
  };
}

export async function requireRoles(
  request: Request,
  db: Db,
  allowedRoles: readonly string[]
): Promise<AuthUser> {
  const user = await requireAuth(request, db);
  if (!allowedRoles.includes(user.role)) {
    const sorted = [...allowedRoles].sort().join(', ');
    throw new AppError(403, `Requires role: ${sorted}`);
  }
  return user;
}

export async function writeAuditLog(
  db: Db,
  params: {
    actorId?: string | null;
    actorRole?: string | null;
    action: string;
    targetId?: unknown;
    targetType?: string | null;
    details?: Record<string, unknown>;
  }
): Promise<void> {
  try {
    await db.collection('auditLogs').insertOne({
      actorId: params.actorId ?? null,
      actorRole: params.actorRole ?? null,
      action: params.action,
      targetId: params.targetId != null ? String(params.targetId) : null,
      targetType: params.targetType ?? null,
      details: params.details ?? {},
      at: utcNow(),
    });
  } catch (err) {
    console.error('[AuditLog] failed:', err);
  }
}

export async function assertGarageAccess(db: Db, user: AuthUser | null, garageId: unknown): Promise<boolean> {
  if (!user || !garageId) return false;
  if (user.role === 'admin') return true;
  const gidStr = String(garageId);
  const gidOid = toObjectId(gidStr);
  if (gidOid) {
    const garage = await db.collection('garages').findOne({ _id: gidOid, ownerId: user.id });
    if (garage) return true;
  }
  const mech = await db.collection('mechanics').findOne({
    garageId: gidStr,
    userId: user.id,
    active: { $ne: false },
  });
  return Boolean(mech);
}

export async function getAccessibleGarageIds(db: Db, user: AuthUser | null): Promise<string[]> {
  if (!user) return [];
  const owned = await db
    .collection('garages')
    .find({ ownerId: user.id }, { projection: { _id: 1 } })
    .limit(100)
    .toArray();
  const assigned = await db
    .collection('mechanics')
    .find({ userId: user.id, active: { $ne: false } }, { projection: { garageId: 1 } })
    .limit(100)
    .toArray();
  const ids = new Set<string>(owned.map((g) => g._id.toHexString()));
  for (const m of assigned) {
    if (m.garageId) ids.add(String(m.garageId));
  }
  return Array.from(ids);
}
