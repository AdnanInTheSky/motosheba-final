// src/lib/domain/appointments.ts — Shared appointment slot, resource provisioning & repair order helpers
import crypto from 'node:crypto';
import type { Db } from 'mongodb';
import { utcNow } from '../serializers';

export const DEFAULT_SLOTS: ReadonlyArray<readonly [string, string]> = [
  ['09:00', '10:00'],
  ['10:00', '11:00'],
  ['11:00', '12:00'],
  ['12:00', '13:00'],
  ['14:00', '15:00'],
  ['15:00', '16:00'],
  ['16:00', '17:00'],
  ['17:00', '18:00'],
];

export async function ensureGarageResources(
  db: Db,
  garageId: string
): Promise<[Array<Record<string, any>>, Array<Record<string, any>>]> {
  let bays = await db
    .collection('serviceBays')
    .find({ garageId, active: { $ne: false } })
    .limit(20)
    .toArray();
  const now = utcNow();

  if (bays.length === 0) {
    const defaults = [
      {
        garageId,
        code: 'BAY-1',
        name: 'Bay 1 (General & Express)',
        type: 'general',
        active: true,
        createdAt: now,
      },
      {
        garageId,
        code: 'BAY-2',
        name: 'Bay 2 (Engine & Diagnostics)',
        type: 'diagnostics',
        active: true,
        createdAt: now,
      },
      {
        garageId,
        code: 'BAY-3',
        name: 'Bay 3 (AC, Brakes & Suspension)',
        type: 'heavy',
        active: true,
        createdAt: now,
      },
    ];
    for (const b of defaults) {
      await db
        .collection('serviceBays')
        .updateOne({ garageId, code: b.code }, { $setOnInsert: b }, { upsert: true });
    }
    bays = await db
      .collection('serviceBays')
      .find({ garageId, active: { $ne: false } })
      .limit(20)
      .toArray();
  }

  let mechanics = await db
    .collection('mechanics')
    .find({ garageId, active: { $ne: false } })
    .limit(30)
    .toArray();

  if (mechanics.length === 0) {
    const defaultMechs = [
      {
        garageId,
        userId: null,
        name: 'Kamrul Hasan (Senior Tech)',
        specialty: 'Engine & Hybrid',
        hourlyRate: 1200,
        active: true,
        createdAt: now,
      },
      {
        garageId,
        userId: null,
        name: 'Rafiqul Islam (Diagnostics)',
        specialty: 'Electrical & AC',
        hourlyRate: 1100,
        active: true,
        createdAt: now,
      },
    ];
    await db.collection('mechanics').insertMany(defaultMechs);
    mechanics = await db
      .collection('mechanics')
      .find({ garageId, active: { $ne: false } })
      .limit(30)
      .toArray();
  }

  return [bays, mechanics];
}

export async function createRepairOrderForAppointment(
  db: Db,
  appointment: Record<string, any>
): Promise<Record<string, any>> {
  const apptIdStr = String(appointment._id);
  const existing = await db.collection('repairOrders').findOne({ appointmentId: apptIdStr });
  if (existing) {
    return existing;
  }

  const now = utcNow();
  const ymd = now.toISOString().slice(0, 10).replace(/-/g, '');
  const orderNumber = `RO-${ymd}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

  const roDoc: Record<string, any> = {
    orderNumber,
    appointmentId: apptIdStr,
    garageId: appointment.garageId,
    garageName: appointment.garageName || '',
    customerId: appointment.customerId,
    customerName: appointment.customerName || '',
    customerPhone: appointment.customerPhone || '',
    customerEmail: appointment.customerEmail || '',
    vehicleId: appointment.vehicleId,
    vehicleInfo: appointment.vehicleInfo || '',
    serviceName: appointment.serviceName || 'General Service',
    bayId: appointment.bayId,
    bayName: appointment.bayName || '',
    assignedMechanicId: appointment.mechanicId,
    assignedMechanicName: appointment.mechanicName || '',
    status: 'Pending',
    estimatedTotal: appointment.price ?? 0,
    internalNotes: [],
    recommendations: [],
    statusHistory: [
      {
        status: 'Pending',
        note: 'Auto-created from confirmed appointment',
        at: now,
      },
    ],
    createdAt: now,
    updatedAt: now,
  };

  const ins = await db.collection('repairOrders').insertOne(roDoc);
  roDoc._id = ins.insertedId;

  await db.collection('vehicleJobCards').insertOne({
    repairOrderId: ins.insertedId.toHexString(),
    garageId: appointment.garageId,
    vehicleId: appointment.vehicleId,
    vehicleInfo: appointment.vehicleInfo || '',
    intakeChecklist: [],
    diagnosticNotes: appointment.notes || '',
    odometerIn: null,
    fuelLevel: null,
    createdAt: now,
    updatedAt: now,
  });

  return roDoc;
}
