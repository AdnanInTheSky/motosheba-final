import type { APIRoute } from 'astro';
import { handleApi, jsonResponse, readJsonBody } from '../../../lib/api-response';
import { calculateLoan } from '../../../lib/validation';

export const POST: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const body = await readJsonBody(request);
    const result = calculateLoan(
      body.vehiclePrice,
      body.downPayment ?? 0,
      body.annualRatePct ?? 11.5,
      body.termMonths ?? 60,
      body.processingFeePct ?? 1.0
    );
    return jsonResponse(result);
  });
