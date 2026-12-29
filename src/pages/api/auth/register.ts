import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import {
  buildAuthCookieHeader,
  hashPassword,
  signToken,
  VALID_ROLES,
  writeAuditLog,
} from '../../../lib/auth';
import { getDb } from '../../../lib/mongodb';
import { utcNow } from '../../../lib/serializers';
import { isValidEmail, sanitize } from '../../../lib/validation';

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const body = await readJsonBody(request);
    const db = await getDb();

    const email = sanitize(body.email, 160).toLowerCase();
    const password = String(body.password || '');
    const name = sanitize(body.name, 120);
    const phone = sanitize(body.phone, 30);
    const requestedRole = sanitize(body.role, 30).toLowerCase() || 'buyer';

    if (!isValidEmail(email)) throw new AppError(400, 'Valid email is required');
    if (password.length < 6) throw new AppError(400, 'Password must be at least 6 characters');
    if (!name) throw new AppError(400, 'Full name is required');
    if (requestedRole === 'admin') throw new AppError(403, 'Admin accounts cannot be self-registered');

    const role = (VALID_ROLES as readonly string[]).includes(requestedRole) ? requestedRole : 'buyer';

    const existing = await db.collection('users').findOne({ email });
    if (existing) throw new AppError(409, 'An account with this email already exists');

    const now = utcNow();
    const userDoc: Record<string, any> = {
      email,
      passwordHash: hashPassword(password),
      name,
      phone,
      role,
      status: 'active',
      verified: role === 'buyer',
      createdAt: now,
      updatedAt: now,
    };
    const ins = await db.collection('users').insertOne(userDoc);
    const userId = ins.insertedId.toHexString();

    await db.collection('profiles').insertOne({
      userId,
      businessName: sanitize(body.businessName, 140),
      licenseNo: sanitize(body.licenseNo, 80),
      city: sanitize(body.city, 60) || 'Dhaka',
      bio: sanitize(body.bio, 400),
      verificationStatus: role === 'buyer' ? 'verified' : 'pending',
      createdAt: now,
      updatedAt: now,
    });

    userDoc._id = ins.insertedId;
    const token = signToken(userDoc);

    await writeAuditLog(db, {
      actorId: userId,
      actorRole: role,
      action: 'user.register',
      targetId: userId,
      targetType: 'user',
      details: { email, role },
    });

    return jsonResponse(
      {
        user: {
          id: userId,
          email,
          name,
          phone,
          role,
          verified: userDoc.verified,
        },
      },
      201,
      { 'Set-Cookie': buildAuthCookieHeader(token) }
    );
  });
