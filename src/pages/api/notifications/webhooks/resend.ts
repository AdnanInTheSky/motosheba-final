import type { APIRoute } from 'astro';
import { AppError, handleApi, jsonResponse } from '../../../../lib/api-response';
import { verifyResendWebhookSignature } from '../../../../lib/integrations/resend';
import { getDb } from '../../../../lib/mongodb';
import { utcNow } from '../../../../lib/serializers';

const STATUS_MAP: Record<string, string> = {
  'email.delivered': 'delivered',
  'email.bounced': 'bounced',
  'email.complained': 'complained',
  'email.delivery_delayed': 'delayed',
};

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const rawBody = Buffer.from(await request.arrayBuffer());

    const verified = verifyResendWebhookSignature(
      rawBody,
      request.headers.get('svix-id'),
      request.headers.get('svix-timestamp'),
      request.headers.get('svix-signature')
    );
    if (!verified) {
      throw new AppError(401, 'Invalid Resend webhook signature');
    }

    let payload: Record<string, any> = {};
    try {
      const parsed = JSON.parse(rawBody.toString('utf-8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        payload = parsed;
      }
    } catch {
      payload = {};
    }

    const eventType = String(payload.type || '');
    const data = payload.data || {};
    const emailId = data.email_id;

    if (emailId) {
      const newState = STATUS_MAP[eventType];
      if (newState) {
        await db.collection('notifications').updateOne(
          { providerMessageId: emailId },
          {
            $set: {
              deliveryState: newState,
              webhookEventType: eventType,
              updatedAt: utcNow(),
            },
          }
        );
      }
    }

    return jsonResponse({ ok: true, eventType });
  });
