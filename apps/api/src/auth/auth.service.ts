import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AuthAccount, AuthAccountChoice } from '@medspread/contracts';
import { Inject, Injectable, UnauthorizedException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { Subscription } from 'rxjs';
import { DataSource, IsNull, Not, type EntityManager } from 'typeorm';
import { onConnection } from '../database/connection-queue';
import { seedDevelopmentStaff } from '../database/seed-development-staff';
import { myDayChanges } from '../days/my-day-changes';
import { NotificationDeviceEntity } from '../notifications/notification.entities';
import { ADMIN_USERNAME } from '../patients/patient-username';
import { PatientEntity } from '../patients/patient.entities';
import { StaffMemberEntity } from '../requests/request.entities';
import { verifyPatientPassword } from './patient-password';

export const DEV_AUTH = Symbol('DEV_AUTH');
export const HOSTED_DEV_ORIGIN = Symbol('HOSTED_DEV_ORIGIN');
export const HOSTED_DEV_PASSWORD_HASH = Symbol('HOSTED_DEV_PASSWORD_HASH');
export const HOSTED_DEV_ADMIN_PASSWORD_HASH = Symbol('HOSTED_DEV_ADMIN_PASSWORD_HASH');
const cookieName = 'medspread_session';
const sessionLifetime = 8 * 60 * 60;
// Match the scrypt work on rejected hosted logins without using the result as a credential.
const dummyPatientPasswordHash = '0'.repeat(32) + ':' + '0'.repeat(128);
// The database reserves `admin`, and generated usernames never contain underscores.
const hostedAdminStaffUsername = '_hosted_admin';

function passwordHash(password: string) {
  return createHash('sha256').update(password, 'utf16le').digest();
}

export function readHostedPasswordHash(file: string | undefined, setting = 'MEDSPREAD_HOSTED_DEV_PASSWORD_FILE') {
  if (!file) throw new Error(`${setting} is required for hosted development.`);
  let password: string;
  try {
    password = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file)).replace(/\r?\n$/, '');
  } catch {
    throw new Error(`${setting} must be a readable UTF-8 file.`);
  }
  if (password.length < 8 || password.length > 1024 || /[\r\n]/.test(password)) {
    throw new Error(`${setting} must contain one password of 8 to 1024 characters.`);
  }
  return passwordHash(password);
}

type Session = { patientId: string | null; staffId: string | null; expiresAt: number; lifetime: AbortController; deviceSessionKey: string };
type Identity = Pick<Session, 'patientId' | 'staffId'> & { account: AuthAccount; session: Session };
export type AuthRequest = IncomingMessage & { identity?: Identity };

function patientAccount({ username, name }: Pick<PatientEntity, 'username' | 'name'>): AuthAccount {
  return { username, name, role: 'patient' };
}

function staffAccount({ username, name, jobTitle }: StaffMemberEntity): AuthAccount {
  return { username: username === hostedAdminStaffUsername ? ADMIN_USERNAME : username, name, jobTitle, role: 'staff' };
}

function sessionToken(request: AuthRequest) {
  return request.headers.cookie?.split(';').map((cookie) => cookie.trim())
    .find((cookie) => cookie.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
}

function deviceSessionKey(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

@Injectable()
export class AuthService implements OnModuleInit, OnModuleDestroy {
  // shortcut: sessions are local to this development process, replace with production authentication before serving other users.
  private readonly sessions = new Map<string, Session>();
  private readonly changes: Subscription;

  constructor(
    @Inject(DataSource) private readonly database: DataSource,
    @Inject(DEV_AUTH) readonly development: boolean,
    @Inject(HOSTED_DEV_ORIGIN) readonly hostedOrigin: URL | null,
    @Inject(HOSTED_DEV_PASSWORD_HASH) private readonly hostedPasswordHash: Buffer | null,
    @Inject(HOSTED_DEV_ADMIN_PASSWORD_HASH) private readonly hostedAdminPasswordHash: Buffer | null,
  ) {
    this.changes = myDayChanges(database).subscribe(({ patientId, revoked }) => {
      if (!revoked) return;
      for (const [token, session] of this.sessions) {
        if (patientId === undefined || session.patientId === patientId) this.revokeToken(token);
      }
    });
  }

  async onModuleInit() {
    if (!this.development) return;
    await onConnection(this.database, () => this.database.transaction(async (manager) => {
      await seedDevelopmentStaff(manager);
      await this.seedHostedAdmin(manager);
    }));
  }

  async seedHostedAdmin(manager: EntityManager) {
    const username = hostedAdminStaffUsername;
    if (this.hostedAdminPasswordHash && !await manager.existsBy(StaffMemberEntity, { username })) {
      await manager.insert(StaffMemberEntity, { id: randomUUID(), username, name: 'Admin', jobTitle: 'Administrator' });
    }
  }

  onModuleDestroy() {
    this.changes.unsubscribe();
    for (const token of this.sessions.keys()) this.revokeToken(token);
  }

  async accounts(): Promise<AuthAccountChoice[]> {
    return onConnection(this.database, async () => {
      const order = { name: 'ASC', username: 'ASC' } as const;
      const patients = await this.database.manager.find(PatientEntity, {
        select: { username: true, name: true, passwordHash: true }, where: { archivedAt: IsNull() }, order,
      });
      const staff = await this.database.manager.find(StaffMemberEntity, { where: { username: Not(hostedAdminStaffUsername) }, order });
      return [...staff.map(staffAccount), ...patients.map((patient) => ({
        ...patientAccount(patient), ...(patient.passwordHash ? { requiresPassword: true as const } : {}),
      }))];
    });
  }

  async identify(request: AuthRequest): Promise<Identity | null> {
    const token = sessionToken(request);
    if (!this.development || !token) return null;
    const session = this.sessions.get(token);
    if (!session) return null;
    if (!this.isActive(token, session)) return null;
    const { patientId, staffId } = session;
    const principal = { patientId, staffId, session };
    if (patientId) {
      const patient = await this.activePatient({ id: patientId });
      if (patient && this.isActive(token, session)) return { account: patientAccount(patient), ...principal };
    } else if (staffId) {
      const staff = await this.findStaff({ id: staffId });
      if (staff && this.isActive(token, session)) return { account: staffAccount(staff), ...principal };
    }
    this.revokeToken(token);
    return null;
  }

  async signIn(username: string, password: string, request: AuthRequest, response: ServerResponse, notificationDeviceToken?: string): Promise<AuthAccount> {
    const admin = username === ADMIN_USERNAME;
    const expectedHash = admin ? this.hostedAdminPasswordHash : this.hostedPasswordHash;
    const patient = admin ? null : await onConnection(this.database, () => this.database.manager.findOne(PatientEntity, {
      select: { id: true, username: true, name: true, passwordHash: true }, where: { username, archivedAt: IsNull() },
    }));
    const staff = patient || username === hostedAdminStaffUsername
      ? null : await this.findStaff({ username: admin ? hostedAdminStaffUsername : username });
    const account = patient ? patientAccount(patient) : staff ? staffAccount(staff) : null;
    const patientHash = patient?.passwordHash;
    const validPassword = patientHash != null
      ? await verifyPatientPassword(password, patientHash)
      : expectedHash ? timingSafeEqual(expectedHash, passwordHash(password)) : !admin && password === 'test';
    if (!account || !validPassword) {
      if (this.hostedOrigin && patientHash == null) await verifyPatientPassword(password, dummyPatientPasswordHash);
      throw new UnauthorizedException('Invalid credentials.');
    }
    await this.revoke(request, notificationDeviceToken);
    const now = performance.now();
    for (const [token, { expiresAt }] of this.sessions) {
      if (expiresAt <= now) this.revokeToken(token);
    }
    const token = randomBytes(32).toString('hex');
    this.sessions.set(token, {
      patientId: patient?.id ?? null, staffId: staff?.id ?? null,
      expiresAt: now + sessionLifetime * 1000, lifetime: new AbortController(),
      deviceSessionKey: deviceSessionKey(token),
    });
    this.setSessionCookie(request, response, token, sessionLifetime);
    return account;
  }

  async signOut(request: AuthRequest, response: ServerResponse) {
    await this.revoke(request);
    this.setSessionCookie(request, response, '', 0);
  }

  private setSessionCookie(request: AuthRequest, response: ServerResponse, token: string, maxAge: number) {
    const secure = this.hostedOrigin && request.headers.host === this.hostedOrigin.host ? '; Secure' : '';
    response.setHeader('Set-Cookie', `${cookieName}=${token}; Max-Age=${maxAge}; Path=/api; HttpOnly; SameSite=Strict${secure}`);
  }

  private async revoke(request: AuthRequest, notificationDeviceToken?: string) {
    const token = sessionToken(request);
    if (token) this.revokeToken(token);
    if (!token && !notificationDeviceToken) return;
    await onConnection(this.database, () => this.database.manager.createQueryBuilder()
      .delete().from(NotificationDeviceEntity).where('session_key = :sessionKey OR token = :deviceToken', {
        sessionKey: token ? deviceSessionKey(token) : null, deviceToken: notificationDeviceToken ?? null,
      }).execute());
  }

  private isActive(token: string, session: Session) {
    if (session.expiresAt <= performance.now()) this.revokeToken(token);
    return !session.lifetime.signal.aborted;
  }

  private revokeToken(token: string) {
    this.sessions.get(token)?.lifetime.abort();
    this.sessions.delete(token);
  }

  private activePatient(where: { id: string } | { username: string }) {
    return onConnection(this.database, () => this.database.manager.findOne(PatientEntity, {
      select: { id: true, username: true, name: true }, where: { ...where, archivedAt: IsNull() },
    }));
  }

  private findStaff(where: { id: string } | { username: string }) {
    return onConnection(this.database, () => this.database.manager.findOneBy(StaffMemberEntity, where));
  }
}
