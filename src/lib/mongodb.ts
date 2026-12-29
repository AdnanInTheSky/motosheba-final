// src/lib/mongodb.ts — Serverless-safe MongoDB Atlas connection manager with pooling & index verification
import { MongoClient, type Db, type Collection, type Document, type IndexSpecification, type CreateIndexesOptions } from 'mongodb';
import { config } from './config';

interface MongoCache {
  client: MongoClient | null;
  clientPromise: Promise<MongoClient> | null;
  indexesEnsured: boolean;
}

const globalForMongo = globalThis as unknown as { __motoshebaMongo?: MongoCache };

const cache: MongoCache =
  globalForMongo.__motoshebaMongo ??
  (globalForMongo.__motoshebaMongo = {
    client: null,
    clientPromise: null,
    indexesEnsured: false,
  });

export async function getMongoClient(): Promise<MongoClient> {
  const uri = config.MONGODB_URI;
  if (!uri) {
    throw new Error('MONGODB_URI environment variable is not set');
  }

  if (cache.client) {
    return cache.client;
  }

  if (!cache.clientPromise) {
    const client = new MongoClient(uri, {
      maxPoolSize: 10,
      maxIdleTimeMS: 20_000,
      serverSelectionTimeoutMS: 8_000,
      connectTimeoutMS: 8_000,
    });
    cache.clientPromise = client
      .connect()
      .then((connected) => {
        cache.client = connected;
        return connected;
      })
      .catch((err) => {
        cache.clientPromise = null;
        throw err;
      });
  }

  return cache.clientPromise;
}

export async function getDb(): Promise<Db> {
  const client = await getMongoClient();
  const db = client.db(config.MONGODB_DB);
  if (!cache.indexesEnsured) {
    cache.indexesEnsured = true;
    // Fire-and-forget index verification so cold starts stay fast
    void ensureIndexes(db).catch(() => {});
  }
  return db;
}

export async function getCol<T extends Document = Document>(name: string): Promise<Collection<T>> {
  const db = await getDb();
  return db.collection<T>(name);
}

type IndexSpec = [string, IndexSpecification, CreateIndexesOptions];

const INDEX_SPECS: IndexSpec[] = [
  ['users', { email: 1 }, { unique: true }],
  ['profiles', { userId: 1 }, { unique: true }],
  ['listings', { title: 'text', description: 'text', make: 'text', model: 'text' }, {}],
  ['listings', { make: 1, model: 1, price: 1 }, {}],
  ['listings', { sellerId: 1, status: 1 }, {}],
  ['inquiries', { listingId: 1, buyerId: 1 }, {}],
  ['reservations', { listingId: 1, buyerId: 1 }, {}],
  ['auditLogs', { at: -1 }, {}],
  ['providers', { type: 1 }, {}],
  ['applications', { applicantId: 1, type: 1 }, {}],
  ['applications', { providerId: 1, status: 1 }, {}],
  ['documents', { expiresAt: 1 }, { expireAfterSeconds: 0 }],
  ['garages', { city: 1 }, {}],
  ['bookings', { garageId: 1, buyerId: 1 }, {}],
  ['complaints', { raisedBy: 1, status: 1 }, {}],
  ['aiFlags', { documentId: 1, reviewStatus: 1 }, {}],
  ['payments', { invoiceNumber: 1 }, { unique: true }],
  ['payments', { userId: 1, createdAt: -1 }, {}],
  ['vehicles', { ownerId: 1, createdAt: -1 }, {}],
  ['vehicles', { registrationNumber: 1 }, { unique: true, sparse: true }],
  ['serviceRecords', { vehicleId: 1, serviceDate: -1 }, {}],
  ['vehicleInspections', { vehicleId: 1, inspectionDate: -1 }, {}],
  ['maintenanceBaselines', { vehicleId: 1 }, { unique: true }],
  ['subscriptions', { userId: 1, createdAt: -1 }, {}],
  ['sosDispatches', { userId: 1, status: 1 }, {}],
  ['usedParts', { status: 1, createdAt: -1 }, {}],
  ['financialProfiles', { userId: 1 }, { unique: true }],
  ['financingProducts', { code: 1 }, { unique: true, sparse: true }],
  ['financingProducts', { active: 1, institutionName: 1 }, {}],
  ['insurancePolicies', { code: 1 }, { unique: true, sparse: true }],
  ['insurancePolicies', { active: 1, providerName: 1 }, {}],
  ['matchingResults', { userId: 1, createdAt: -1 }, {}],
  ['matchingResults', { vehicleRefId: 1 }, {}],
  ['inspectionTemplates', { version: 1 }, { unique: true }],
  ['digitalInspections', { vehicleId: 1, inspectionDate: -1 }, {}],
  ['digitalInspections', { inspectorId: 1, status: 1 }, {}],
  ['digitalInspections', { referenceCode: 1 }, { unique: true, sparse: true }],
  ['inspectionReports', { reportId: 1 }, { unique: true }],
  ['inspectionReports', { inspectionId: 1, generatedAt: -1 }, {}],
  ['inspectionReports', { vehicleId: 1, generatedAt: -1 }, {}],
  ['serviceBays', { garageId: 1, code: 1 }, { unique: true }],
  ['mechanics', { garageId: 1, userId: 1 }, {}],
  ['appointments', { garageId: 1, date: 1, startTime: 1 }, {}],
  ['appointments', { customerId: 1, createdAt: -1 }, {}],
  ['calendarEvents', { appointmentId: 1 }, { unique: true, sparse: true }],
  ['repairOrders', { garageId: 1, status: 1, createdAt: -1 }, {}],
  ['repairOrders', { customerId: 1, createdAt: -1 }, {}],
  ['repairOrders', { assignedMechanicId: 1, status: 1 }, {}],
  ['vehicleJobCards', { repairOrderId: 1 }, { unique: true }],
  ['laborRecords', { repairOrderId: 1, createdAt: -1 }, {}],
  ['partsUsage', { repairOrderId: 1, createdAt: -1 }, {}],
  ['invoices', { invoiceNumber: 1 }, { unique: true }],
  ['invoices', { repairOrderId: 1 }, {}],
  ['invoices', { customerId: 1, createdAt: -1 }, {}],
  ['garageFinancingApplications', { garageId: 1, createdAt: -1 }, {}],
  ['garageFinancingApplications', { status: 1, createdAt: -1 }, {}],
  ['financingDocuments', { applicationId: 1, createdAt: -1 }, {}],
  ['vehicleLoanApplications', { ownerId: 1, createdAt: -1 }, {}],
  ['vehicleLoanApplications', { vehicleId: 1, status: 1 }, {}],
  ['vehicleOwnershipVerifications', { loanApplicationId: 1 }, { unique: true }],
  ['insuranceQuotes', { customerId: 1, createdAt: -1 }, {}],
  ['insuranceClaims', { claimNumber: 1 }, { unique: true }],
  ['insuranceClaims', { customerId: 1, createdAt: -1 }, {}],
  ['userInsurancePolicies', { policyNumber: 1 }, { unique: true }],
  ['userInsurancePolicies', { holderId: 1, renewalDate: 1 }, {}],
  ['notifications', { dedupeKey: 1 }, { unique: true, sparse: true }],
  ['notifications', { userId: 1, createdAt: -1 }, {}],
  ['notificationTemplates', { eventKey: 1 }, { unique: true }],
  ['notificationPreferences', { userId: 1 }, { unique: true }],
  ['wholesaleParts', { sku: 1 }, { unique: true }],
  ['wholesaleParts', { category: 1, active: 1 }, {}],
  ['partsPurchaseOrders', { poNumber: 1 }, { unique: true }],
  ['partsPurchaseOrders', { garageId: 1, createdAt: -1 }, {}],
  ['partsPurchaseOrders', { paymentStatus: 1, creditDueDate: 1 }, {}],
  ['garageCreditAccounts', { garageId: 1 }, { unique: true }],
  ['creditLedgerEntries', { garageId: 1, createdAt: -1 }, {}],
];

export async function ensureIndexes(db: Db): Promise<void> {
  await Promise.all(
    INDEX_SPECS.map(([collectionName, keys, opts]) =>
      db.collection(collectionName).createIndex(keys, opts).catch(() => {})
    )
  );
}
