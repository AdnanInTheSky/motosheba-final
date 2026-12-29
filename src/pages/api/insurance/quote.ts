import type { APIRoute } from 'astro';
import { handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { getDb } from '../../../lib/mongodb';
import { calculateInsuranceQuote, sanitize } from '../../../lib/validation';

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const body = await readJsonBody(request);

    const quote = calculateInsuranceQuote(
      body.vehicleValue,
      body.vehicleYear ?? 2022,
      sanitize(body.coverageType, 30) || 'comprehensive',
      body.engineCc ?? 1500,
      body.claimFreeYears ?? 0
    );

    const insurers = await db
      .collection('providers')
      .find({ type: 'insurer' })
      .sort({ name: 1 })
      .limit(20)
      .toArray();

    const offers = insurers.map((ins, idx) => {
      const mult = 1.0 + idx * 0.04;
      return {
        providerId: ins._id.toHexString(),
        providerName: ins.name ?? null,
        isSimulated: Boolean(ins.isSimulated ?? true),
        estimatedAnnualPremium: Math.round(quote.totalAnnualPremium * mult),
        coverageType: quote.coverageType,
      };
    });

    return jsonResponse({ quote, offers });
  });
