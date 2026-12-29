import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import {
  buildAuthCookieHeader,
  signToken,
  verifyPassword,
  writeAuditLog,
} from '../../../lib/auth';
import { getDb } from '../../../lib/mongodb';
import { sanitize } from '../../../lib/validation';

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const body = await readJsonBody(request);
    const db = await getDb();

    const email = sanitize(body.email, 160).toLowerCase();
    const password = String(body.password || '');

    if (!email || !password) throw new AppError(400, 'Email and password are required');

    const user = await db.collection('users').findOne({ email });
    if (!user || !verifyPassword(password, user.passwordHash)) {
      throw new AppError(401, 'Invalid email or password');
    }
    if (user.status === 'suspended') {
      throw new AppError(403, 'This account has been suspended');
    }

    const token = signToken(user);
    const userId = user._id.toHexString();

    await writeAuditLog(db, {
      actorId: userId,
      actorRole: user.role,
      action: 'user.login',
      targetId: userId,
      targetType: 'user',
    });

    return jsonResponse(
      {
        user: {
          id: userId,
          email: user.email || '',
          name: user.name || '',
          phone: user.phone || '',
          role: user.role || 'buyer',
          verified: Boolean(user.verified),
        },
      },
      200,
      { 'Set-Cookie': buildAuthCookieHeader(token) }
    );
  });
