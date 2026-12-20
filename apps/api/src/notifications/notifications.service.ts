import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger, NotFoundException, UnauthorizedException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { DataSource, IsNull, LessThanOrEqual, type EntityManager } from 'typeorm';
import { publicStaffUsername } from '../auth/auth.service';
import { onConnection } from '../database/connection-queue';
import { CareRequestEntity, StaffMemberEntity } from '../requests/request.entities';
import { PatientEntity } from '../patients/patient.entities';
import { PUSH_TRANSPORT, type NotificationText, type PushOutcome, type PushTransport } from './firebase-push';
import { readNotificationCandidates, readyBody, type NotificationCandidate } from './notification-candidates';
import { NotificationDeliveryEntity, NotificationDeviceEntity, NotificationPreferenceEntity } from './notification.entities';

type Preferences = Omit<NotificationPreferenceEntity, 'patientId'>;
type LegacyPreferences = { upcoming: boolean; closing: boolean };
type DeviceSession = { patientId: string | null; staffId: string | null; deviceSessionKey: string; lifetime: AbortController; expiresAt: number };
type TestNotification =
  | { patientId: string; kind: NotificationCandidate['kind'] | 'request-updated' }
  | { staffId: string; kind: 'request-assigned' };
type Recipient = Pick<PatientEntity, 'id' | 'name' | 'username'> & { deviceCount: number };

const defaults: Preferences = { scheduledDoses: true, upcomingGroups: true, closing: true };
const requestUpdate = {
  title: 'Medspread', body: 'You have a request update.', route: 'patient-requests',
} satisfies NotificationText;
const testNotifications = {
  'request-assigned': {
    title: 'Medspread test · Alex Example', body: 'Could we talk about my schedule?', route: 'staff-requests',
  },
  'request-updated': { ...requestUpdate, title: 'Medspread test · Request update' },
  medication: { title: 'Medspread test · Upcoming medication', body: 'Example medication is scheduled for 9:00 AM.' },
  ready: { title: 'Medspread test · Medication is ready now', body: readyBody('9:00 AM') },
  group: { title: 'Medspread test · Upcoming event', body: 'Example event starts at 10:00 AM.' },
  closing: { title: 'Medspread test · Window closing', body: 'Example medication window closes at 10:30 AM.' },
} satisfies Record<TestNotification['kind'], NotificationText>;

function notificationPreview(value: string, limit: number) {
  const text = value.replace(/\s+/gu, ' ').trim();
  const characters = [...text];
  if (characters.length <= limit) return text;
  return characters.slice(0, limit - 1).join('').trimEnd() + '…';
}

function activePatient(manager: EntityManager, id: string) {
  return manager.findOneBy(PatientEntity, { id, archivedAt: IsNull() });
}

const category = {
  medication: 'scheduledDoses',
  ready: 'scheduledDoses',
  group: 'upcomingGroups',
  closing: 'closing',
} satisfies Record<NotificationCandidate['kind'], keyof Preferences>;

export function toLegacyPreferences({ scheduledDoses, upcomingGroups, closing }: Preferences): LegacyPreferences {
  return { upcoming: scheduledDoses || upcomingGroups, closing };
}

async function testOwner(manager: EntityManager, input: TestNotification) {
  if ('staffId' in input) {
    if (!await manager.existsBy(StaffMemberEntity, { id: input.staffId })) throw new NotFoundException('Staff member not found.');
    return { staffId: input.staffId };
  }
  if (!await activePatient(manager, input.patientId)) throw new NotFoundException('Patient not found.');
  return { patientId: input.patientId };
}

function deviceKey(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

@Injectable()
export class NotificationsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationsService.name);
  private timer?: NodeJS.Timeout;
  private running: Promise<void> | undefined;

  constructor(
    @Inject(DataSource) private readonly database: DataSource,
    @Inject(PUSH_TRANSPORT) private readonly transport: PushTransport | null,
  ) {}

  onModuleInit() {
    if (!this.transport) return;
    this.timer = setInterval(() => {
      this.running ??= this.dispatch().catch(() => {
        this.logger.warn('Could not scan patient notifications.');
      }).finally(() => { this.running = undefined; });
    }, 15_000).unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.running;
  }

  preferences(patientId: string): Promise<Preferences> {
    return onConnection(this.database, async () => {
      const { manager } = this.database;
      if (!await activePatient(manager, patientId)) throw new UnauthorizedException();
      const { scheduledDoses, upcomingGroups, closing } = await manager.findOneBy(NotificationPreferenceEntity, { patientId }) ?? defaults;
      return { scheduledDoses, upcomingGroups, closing };
    });
  }

  updatePreferences(patientId: string, input: Preferences | LegacyPreferences) {
    return onConnection(this.database, async () => {
      const { manager } = this.database;
      if (!await activePatient(manager, patientId)) throw new UnauthorizedException();
      let preferences: Preferences;
      if ('upcoming' in input) {
        const { upcoming, closing } = input;
        const current = await manager.findOneBy(NotificationPreferenceEntity, { patientId }) ?? defaults;
        // Legacy clients send the combined value even when they only change closing.
        preferences = upcoming === toLegacyPreferences(current).upcoming
          ? { scheduledDoses: current.scheduledDoses, upcomingGroups: current.upcomingGroups, closing }
          : { scheduledDoses: upcoming, upcomingGroups: upcoming, closing };
      } else {
        preferences = input;
      }
      await manager.upsert(NotificationPreferenceEntity, { patientId, ...preferences }, ['patientId']);
      return preferences;
    });
  }

  registerDevice(session: DeviceSession, token: string) {
    return onConnection(this.database, () => this.database.transaction(async (manager) => {
      const { patientId, staffId, deviceSessionKey: sessionKey } = session;
      const active = patientId ? await activePatient(manager, patientId)
        : staffId && await manager.existsBy(StaffMemberEntity, { id: staffId });
      if (!active || session.lifetime.signal.aborted || session.expiresAt <= performance.now()) throw new UnauthorizedException();
      const previous = await manager.findOneBy(NotificationDeviceEntity, { sessionKey });
      if (previous && previous.token !== token) {
        if (patientId) await manager.query(`
          INSERT INTO notification_delivery (patient_id, occurrence_id, device_key, expires_at)
          SELECT patient_id, occurrence_id, ?, expires_at FROM notification_delivery
          WHERE patient_id = ? AND device_key = ? AND expires_at > ?
          ON CONFLICT (patient_id, occurrence_id, device_key) DO NOTHING
        `, [deviceKey(token), patientId, deviceKey(previous.token), Date.now()]);
        await manager.delete(NotificationDeviceEntity, { token: previous.token, sessionKey });
      }
      await manager.upsert(NotificationDeviceEntity, { token, patientId, staffId, sessionKey }, ['token']);
    }));
  }

  unregisterDevice(sessionKey: string, token: string) {
    return onConnection(this.database, async () => {
      await this.database.manager.delete(NotificationDeviceEntity, { sessionKey, token });
    });
  }

  async recipients(role: 'staff' | 'patient'): Promise<Recipient[]> {
    const table = role === 'staff' ? 'staff_member' : 'patient';
    const recipients: Recipient[] = await onConnection(this.database, () => this.database.query(`
      SELECT id, name, username, COUNT(device.token) AS deviceCount FROM ${table} AS account
      LEFT JOIN notification_device AS device ON device.${role}_id = account.id
      ${role === 'patient' ? 'WHERE account.archived_at IS NULL' : ''}
      GROUP BY account.id ORDER BY name, username
    `));
    return role === 'staff' ? recipients.map(({ username, ...recipient }) => ({
      ...recipient, username: publicStaffUsername(username),
    })) : recipients;
  }

  previewTest(input: TestNotification) {
    return onConnection(this.database, async () => {
      await testOwner(this.database.manager, input);
      return testNotifications[input.kind];
    });
  }

  async sendTest(input: TestNotification) {
    const transport = this.transport;
    const pending = await onConnection(this.database, async () => {
      const { manager } = this.database;
      const owner = await testOwner(manager, input);
      const { kind } = input;
      if ('patientId' in input && input.kind !== 'request-updated') {
        const preferences = await manager.findOneBy(NotificationPreferenceEntity, { patientId: input.patientId }) ?? defaults;
        if (!preferences[category[input.kind]]) return 'This patient has this reminder category turned off.';
      }
      const devices = await manager.findBy(NotificationDeviceEntity, owner);
      if (!devices.length) return 'This recipient has no registered devices.';
      if (!transport) return 'Push delivery is disabled.';
      const expiresAt = Date.now() + 60_000;
      return devices.map((device) => this.deliver(transport, device, testNotifications[kind], expiresAt));
    });
    if (typeof pending === 'string') return { message: pending };
    const outcomes = await Promise.all(pending);
    const accepted = outcomes.filter((outcome) => outcome === 'accepted').length;
    const unregistered = outcomes.filter((outcome) => outcome === 'unregistered').length;
    const summary = `Push provider accepted ${accepted} of ${outcomes.length} test notifications.`;
    return { message: unregistered ? `${summary} Removed ${unregistered} unregistered devices.` : summary };
  }

  async dispatch() {
    const transport = this.transport;
    if (!transport) return;
    const patients: { id: string }[] = await onConnection(this.database, async () => {
      await this.database.manager.delete(NotificationDeliveryEntity, { expiresAt: LessThanOrEqual(Date.now()) });
      return this.database.query(`
        SELECT patient.id FROM patient LEFT JOIN notification_preference AS pref ON pref.patient_id = patient.id
        WHERE patient.archived_at IS NULL AND COALESCE(pref.scheduled_doses OR pref.upcoming_groups OR pref.closing, ?)
          AND EXISTS (SELECT 1 FROM notification_device WHERE patient_id = patient.id)
      `, [Number(defaults.scheduledDoses || defaults.upcomingGroups || defaults.closing)]);
    });
    const pending: Promise<PushOutcome>[] = [];
    try {
      await this.startRequestDeliveries(transport, pending);
      for (const { id } of patients) await this.startPatientDeliveries(id, transport, pending);
    } finally {
      const outcomes = await Promise.all(pending);
      if (outcomes.includes('failed')) this.logger.warn('Push provider did not confirm a notification.');
    }
  }

  private startRequestDeliveries(transport: PushTransport, pending: Promise<PushOutcome>[]) {
    return onConnection(this.database, async () => {
      const { manager } = this.database;
      // shortcut: claim before sending, add provider receipts before retrying uncertain sends.
      const events: { request_id: string; status: string; expires_at: number }[] = await manager.query(
        'DELETE FROM request_notification RETURNING request_id, status, expires_at',
      );
      for (const event of events) {
        if (event.expires_at <= Date.now()) continue;
        const request = await manager.findOneBy(CareRequestEntity, { id: event.request_id });
        if (!request) continue;
        const patient = await activePatient(manager, request.patientId);
        if (!patient) continue;
        const { recipientId, message } = request;
        const delivery = event.status === 'sent'
          ? recipientId && message && {
            owner: { staffId: recipientId },
            text: {
              title: notificationPreview(patient.name, 100),
              body: notificationPreview(message, 160),
              route: 'staff-requests',
            } satisfies NotificationText,
          }
          : { owner: { patientId: patient.id }, text: requestUpdate };
        if (!delivery) continue;
        for (const device of await manager.findBy(NotificationDeviceEntity, delivery.owner)) {
          pending.push(this.deliver(transport, device, delivery.text, event.expires_at));
        }
      }
    });
  }

  private startPatientDeliveries(id: string, transport: PushTransport, pending: Promise<PushOutcome>[]) {
    return onConnection(this.database, async () => {
      const { manager } = this.database;
      const patient = await activePatient(manager, id);
      if (!patient) return;
      const options = await manager.findOneBy(NotificationPreferenceEntity, { patientId: id }) ?? defaults;
      const devices = await manager.findBy(NotificationDeviceEntity, { patientId: id });
      const candidates = await readNotificationCandidates(manager, patient, Date.now());
      for (const candidate of candidates) {
        if (!options[category[candidate.kind]] || candidate.dueAt > Date.now()) continue;
        const { title, body, target, expiresAt, claimUntil = expiresAt } = candidate;
        for (const device of devices) {
          if (expiresAt <= Date.now()) continue;
          // shortcut: keep claims after uncertain failures, reconsider retries if the provider exposes delivery receipts.
          const claimed: unknown[] = await manager.query(`
            INSERT INTO notification_delivery (patient_id, occurrence_id, device_key, expires_at) VALUES (?, ?, ?, ?)
            ON CONFLICT (patient_id, occurrence_id, device_key) DO NOTHING RETURNING device_key
          `, [id, candidate.id, deviceKey(device.token), claimUntil]);
          if (claimed.length) pending.push(this.deliver(transport, device, { title, body, ...(target && { target }) }, expiresAt));
        }
      }
    });
  }

  private async deliver(transport: PushTransport, device: NotificationDeviceEntity, text: NotificationText, expiresAt: number) {
    try {
      const outcome = await transport(device.token, text, expiresAt);
      if (outcome === 'unregistered') {
        await onConnection(this.database, async () => { await this.database.manager.delete(NotificationDeviceEntity, { token: device.token, sessionKey: device.sessionKey }); });
      }
      return outcome;
    } catch {
      return 'failed';
    }
  }
}
