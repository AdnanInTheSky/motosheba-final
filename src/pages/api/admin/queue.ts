import type { APIRoute } from 'astro';
import { handleApi, jsonResponse } from '../../../lib/api-response';
import { requireRoles } from '../../../lib/auth';
import { getDb } from '../../../lib/mongodb';

export const GET: APIRoute = async ({ request }) =>
  handleApi(async () => {
    const db = await getDb();
    await requireRoles(request, db, ['admin']);

    const [pendingVerifications, pendingListings, openComplaints, totalUsers, totalApps, aiFlags] =
      await Promise.all([
        db.collection('profiles').find({ verificationStatus: 'pending' }).sort({ updatedAt: -1 }).limit(100).toArray(),
        db
          .collection('listings')
          .find({ status: { $in: ['pending_review', 'flagged'] } })
          .sort({ createdAt: -1 })
          .limit(100)
          .toArray(),
        db.collection('complaints').find({ status: 'open' }).sort({ createdAt: -1 }).limit(100).toArray(),
        db.collection('users').countDocuments({}),
        db.collection('applications').countDocuments({}),
        db.collection('aiFlags').find({}).limit(500).toArray(),
      ]);

    const totalFlags = aiFlags.length;
    const pendingFlags = aiFlags.filter((f) => f.reviewStatus === 'pending').length;
    const confirmedFlags = aiFlags.filter((f) => f.reviewStatus === 'confirmed').length;
    const dismissedFlags = aiFlags.filter((f) => f.reviewStatus === 'dismissed').length;
    const reviewed = confirmedFlags + dismissedFlags;
    const precisionPct = reviewed > 0 ? Math.round((confirmedFlags / reviewed) * 1000) / 10 : 100.0;
    const falsePosPct = reviewed > 0 ? Math.round((dismissedFlags / reviewed) * 1000) / 10 : 0.0;

    return jsonResponse({
      pendingVerifications,
      pendingListings,
      openComplaints,
      metrics: {
        totalUsers,
        totalApplications: totalApps,
        totalAiFlags: totalFlags,
        pendingAiFlags: pendingFlags,
        extractionPrecisionPct: precisionPct,
        falsePositiveRatePct: falsePosPct,
      },
    });
  });
