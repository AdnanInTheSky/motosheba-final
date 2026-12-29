import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { requireRoles, writeAuditLog } from '../../../lib/auth';
import { retryNotification } from '../../../lib/domain/notifications';
import { getDb } from '../../../lib/mongodb';

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await requireRoles(request, db, ['admin']);
    const body = await readJsonBody(request);

    const notifId = body.id || body.notificationId;
    if (!notifId) {
      throw new AppError(400, 'Notification id is required');
    }

    const updated = await retryNotification(db, String(notifId));
    if (!updated) {
      throw new AppError(404, 'Notification not found');
    }

    await writeAuditLog(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'notification.retry',
      targetId: String(updated._id),
      targetType: 'notification',
      details: { status: updated.status },
    });

    return jsonResponse({ ok: true, item: updated });
  });
