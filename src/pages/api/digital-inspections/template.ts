import type { APIRoute } from 'astro';
import { handleApi, jsonResponse } from '../../../lib/api-response';
import { INSPECTION_TEMPLATE_150, TEMPLATE_VERSION } from '../../../lib/domain/template-150';
import { getDb } from '../../../lib/mongodb';
import { utcNow } from '../../../lib/serializers';

export const GET: APIRoute = async () =>
  handleApi(async () => {
    const db = await getDb();
    let tpl: Record<string, any> | null = await db
      .collection('inspectionTemplates')
      .findOne({ version: TEMPLATE_VERSION });

    if (!tpl) {
      await db.collection('inspectionTemplates').updateOne(
        { version: TEMPLATE_VERSION },
        { $setOnInsert: { ...INSPECTION_TEMPLATE_150, createdAt: utcNow() } },
        { upsert: true }
      );
      tpl = INSPECTION_TEMPLATE_150;
    }

    return jsonResponse({ template: tpl });
  });
