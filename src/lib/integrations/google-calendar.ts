// src/lib/integrations/google-calendar.ts — Google Calendar API v3 + local mock sandbox adapter
import crypto from 'node:crypto';
import { config } from '../config';
import { formatIso, utcNow } from '../serializers';

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_CALENDAR_BASE = 'https://www.googleapis.com/calendar/v3';

export function getGoogleCalendarConfig() {
  const clientId = config.GOOGLE_CALENDAR_CLIENT_ID.trim();
  const clientSecret = config.GOOGLE_CALENDAR_CLIENT_SECRET.trim();
  const refreshToken = config.GOOGLE_CALENDAR_REFRESH_TOKEN.trim();
  const calendarId = (config.GOOGLE_CALENDAR_ID || 'primary').trim();
  const hasLive = Boolean(clientId && clientSecret && refreshToken);
  return {
    clientId,
    clientSecret,
    refreshToken,
    calendarId,
    hasLiveConfig: hasLive,
    mode: hasLive ? 'google_calendar_v3' : 'mock_sandbox_adapter',
  };
}

export function buildEventPayload(
  appointment: Record<string, any>,
  garage?: Record<string, any> | null
) {
  const dateStr = appointment.date ?? '';
  const startTime = appointment.startTime ?? '10:00';
  const endTime = appointment.endTime ?? '11:00';
  const garageName = garage?.name || appointment.garageName || 'MotoSheba Workshop';
  const location = garage?.address || garage?.city || 'Dhaka, Bangladesh';
  const serviceName = appointment.serviceName || 'Vehicle Service';
  const vehicleInfo = appointment.vehicleInfo || 'Vehicle';
  const summary = `MotoSheba: ${serviceName} — ${vehicleInfo}`;
  const description = [
    `Appointment Ref: ${appointment.referenceCode ?? ''}`,
    `Workshop: ${garageName}`,
    `Customer: ${appointment.customerName ?? ''} (${appointment.customerPhone ?? ''})`,
    `Vehicle: ${vehicleInfo}`,
    `Bay: ${appointment.bayName ?? 'Standard Bay'} | Mechanic: ${appointment.mechanicName ?? 'Assigned Technician'}`,
    `Notes: ${appointment.notes || 'None'}`,
  ].join('\n');

  return {
    summary,
    location,
    description,
    start: { dateTime: `${dateStr}T${startTime}:00+06:00`, timeZone: 'Asia/Dhaka' },
    end: { dateTime: `${dateStr}T${endTime}:00+06:00`, timeZone: 'Asia/Dhaka' },
  };
}

async function getAccessToken(cfg: ReturnType<typeof getGoogleCalendarConfig>) {
  try {
    const form = new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      refresh_token: cfg.refreshToken,
      grant_type: 'refresh_token',
    });
    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      signal: AbortSignal.timeout(10_000),
    });
    const data: Record<string, any> = await res.json().catch(() => ({}));
    if (res.status === 200 && data.access_token) {
      return { ok: true as const, accessToken: String(data.access_token) };
    }
    const err = data.error_description || data.error || `OAuth refresh failed (${res.status})`;
    return {
      ok: false as const,
      error: String(err),
      authExpired: data.error === 'invalid_grant' || res.status === 401,
    };
  } catch (err: any) {
    return { ok: false as const, error: String(err?.message ?? err), authExpired: false };
  }
}

export async function createCalendarEvent(
  appointment: Record<string, any>,
  garage?: Record<string, any> | null
): Promise<Record<string, any>> {
  const cfg = getGoogleCalendarConfig();
  const payload = buildEventPayload(appointment, garage);
  if (!cfg.hasLiveConfig) {
    return {
      ok: true,
      mode: 'mock_sandbox_adapter',
      syncStatus: 'mock_synced',
      externalEventId: `gcal_mock_${crypto.randomBytes(6).toString('hex')}`,
      calendarId: cfg.calendarId,
      htmlLink: null,
      syncedAt: formatIso(utcNow()),
      payload,
      message:
        'Synced with local Mock Calendar Adapter (configure GOOGLE_CALENDAR_* env vars for live Google Calendar v3).',
    };
  }

  const tok = await getAccessToken(cfg);
  if (!tok.ok) {
    return {
      ok: false,
      mode: 'google_calendar_v3',
      syncStatus: tok.authExpired ? 'auth_expired' : 'failed',
      error: tok.error,
    };
  }

  try {
    const url = `${GOOGLE_CALENDAR_BASE}/calendars/${encodeURIComponent(cfg.calendarId)}/events`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tok.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(12_000),
    });
    const data: Record<string, any> = await res.json().catch(() => ({}));
    if (res.status === 200 || res.status === 201) {
      return {
        ok: true,
        mode: 'google_calendar_v3',
        syncStatus: 'synced',
        externalEventId: data.id,
        calendarId: cfg.calendarId,
        htmlLink: data.htmlLink ?? null,
        syncedAt: formatIso(utcNow()),
      };
    }
    const syncStatus = res.status === 401 ? 'auth_expired' : res.status === 409 ? 'conflict' : 'failed';
    return {
      ok: false,
      mode: 'google_calendar_v3',
      syncStatus,
      error: data.error?.message || `Google Calendar API error (${res.status})`,
    };
  } catch (err: any) {
    return { ok: false, mode: 'google_calendar_v3', syncStatus: 'failed', error: String(err?.message ?? err) };
  }
}

export async function updateCalendarEvent(
  externalEventId: string | null | undefined,
  appointment: Record<string, any>,
  garage?: Record<string, any> | null
): Promise<Record<string, any>> {
  const cfg = getGoogleCalendarConfig();
  if (!externalEventId || String(externalEventId).startsWith('gcal_mock_') || !cfg.hasLiveConfig) {
    return {
      ok: true,
      mode: 'mock_sandbox_adapter',
      syncStatus: 'mock_synced',
      externalEventId: externalEventId || `gcal_mock_${crypto.randomBytes(6).toString('hex')}`,
      calendarId: cfg.calendarId,
      syncedAt: formatIso(utcNow()),
    };
  }

  const tok = await getAccessToken(cfg);
  if (!tok.ok) {
    return {
      ok: false,
      mode: 'google_calendar_v3',
      syncStatus: tok.authExpired ? 'auth_expired' : 'failed',
      error: tok.error,
    };
  }

  const payload = buildEventPayload(appointment, garage);
  try {
    const url = `${GOOGLE_CALENDAR_BASE}/calendars/${encodeURIComponent(cfg.calendarId)}/events/${encodeURIComponent(externalEventId)}`;
    const res = await fetch(url, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${tok.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(12_000),
    });
    const data: Record<string, any> = await res.json().catch(() => ({}));
    if (res.status === 200) {
      return {
        ok: true,
        mode: 'google_calendar_v3',
        syncStatus: 'synced',
        externalEventId: data.id || externalEventId,
        calendarId: cfg.calendarId,
        htmlLink: data.htmlLink ?? null,
        syncedAt: formatIso(utcNow()),
      };
    }
    const syncStatus = res.status === 401 ? 'auth_expired' : res.status === 409 ? 'conflict' : 'failed';
    return {
      ok: false,
      mode: 'google_calendar_v3',
      syncStatus,
      error: data.error?.message || `Google Calendar update failed (${res.status})`,
    };
  } catch (err: any) {
    return { ok: false, mode: 'google_calendar_v3', syncStatus: 'failed', error: String(err?.message ?? err) };
  }
}

export async function deleteCalendarEvent(
  externalEventId: string | null | undefined
): Promise<Record<string, any>> {
  const cfg = getGoogleCalendarConfig();
  if (!externalEventId || String(externalEventId).startsWith('gcal_mock_') || !cfg.hasLiveConfig) {
    return {
      ok: true,
      mode: 'mock_sandbox_adapter',
      syncStatus: 'cancelled_synced',
      externalEventId: externalEventId ?? null,
      syncedAt: formatIso(utcNow()),
    };
  }

  const tok = await getAccessToken(cfg);
  if (!tok.ok) {
    return {
      ok: false,
      mode: 'google_calendar_v3',
      syncStatus: tok.authExpired ? 'auth_expired' : 'failed',
      error: tok.error,
    };
  }

  try {
    const url = `${GOOGLE_CALENDAR_BASE}/calendars/${encodeURIComponent(cfg.calendarId)}/events/${encodeURIComponent(externalEventId)}`;
    const res = await fetch(url, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tok.accessToken}` },
      signal: AbortSignal.timeout(12_000),
    });
    if ([200, 204, 404, 410].includes(res.status)) {
      return {
        ok: true,
        mode: 'google_calendar_v3',
        syncStatus: 'cancelled_synced',
        externalEventId,
        syncedAt: formatIso(utcNow()),
      };
    }
    return {
      ok: false,
      mode: 'google_calendar_v3',
      syncStatus: 'failed',
      error: `Google Calendar delete failed (${res.status})`,
    };
  } catch (err: any) {
    return { ok: false, mode: 'google_calendar_v3', syncStatus: 'failed', error: String(err?.message ?? err) };
  }
}
