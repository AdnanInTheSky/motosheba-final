import type { APIRoute } from 'astro';
import { AppError, handleApi } from '../../../lib/api-response';
import { getOptionalUser } from '../../../lib/auth';
import { generateInspectionPdfBytes } from '../../../lib/domain/pdf-export';
import { compileVehicleHistory } from '../../../lib/domain/template-150';
import { getDb } from '../../../lib/mongodb';
import { toObjectId } from '../../../lib/serializers';
import { sanitize } from '../../../lib/validation';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    const user = await getOptionalUser(request, db);
    const url = new URL(request.url);
    const reportId = url.searchParams.get('reportId');
    const inspectionId = url.searchParams.get('inspectionId');

    let reportMeta: Record<string, any> | null = null;
    let insp: Record<string, any> | null = null;

    if (reportId) {
      reportMeta = await db
        .collection('inspectionReports')
        .findOne({ reportId: sanitize(reportId, 80) });
      if (!reportMeta) {
        throw new AppError(404, 'Inspection report not found');
      }
      const oid = toObjectId(reportMeta.inspectionId);
      insp = oid ? await db.collection('digitalInspections').findOne({ _id: oid }) : null;
    } else if (inspectionId) {
      const oid = toObjectId(inspectionId);
      if (!oid) {
        throw new AppError(400, 'Invalid inspectionId');
      }
      insp = await db.collection('digitalInspections').findOne({ _id: oid });
      if (insp) {
        reportMeta = await db
          .collection('inspectionReports')
          .findOne({ inspectionId: oid.toHexString() }, { sort: { generatedAt: -1 } });
      }
    } else {
      throw new AppError(400, 'reportId or inspectionId is required');
    }

    if (!insp) {
      throw new AppError(404, 'Digital inspection not found');
    }

    const vidOid = toObjectId(insp.vehicleId);
    const vehicle = vidOid ? await db.collection('vehicles').findOne({ _id: vidOid }) : null;
    if (!vehicle) {
      throw new AppError(404, 'Linked vehicle not found');
    }

    const canAccess = Boolean(
      (user && (user.role === 'admin' || user.role === 'garage' || vehicle.ownerId === user.id)) ||
        (vehicle.publicPassportEnabled && insp.status === 'submitted')
    );
    if (!canAccess) {
      throw new AppError(403, 'Forbidden');
    }

    const includePii = Boolean(user && (user.role === 'admin' || vehicle.ownerId === user.id));
    const history = await compileVehicleHistory(db, vehicle, {
      includeOwnerPii: includePii,
      excludeInspectionId: String(insp._id),
    });

    const pdfBytes = await generateInspectionPdfBytes({
      inspection: insp,
      vehicle,
      history,
      reportMeta,
    });

    const filename = `MotoSheba-Inspection-${reportMeta?.reportId || insp.referenceCode || 'report'}.pdf`;
    return new Response(Buffer.from(pdfBytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${filename}"`,
      },
    });
  });
