import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AuthAccount } from '@medspread/contracts';
import { Inject, Injectable, UnauthorizedException, type OnModuleDestroy } from '@nestjs/common';
import type { Subscription } from 'rxjs';
import { DataSource, IsNull } from 'typeorm';
import { onConnection } from '../database/connection-queue';
import { myDayChanges } from '../days/my-day-changes';
import { NotificationDeviceEntity } from '../notifications/notification.entities';
import { PatientEntity } from '../patients/patient.entities';
import { ADMIN_USERNAME } from '../patients/patient-username';
import { StaffMemberEntity } from '../requests/request.entities';

export const DEV_AUTH = Symbol('DEV_AUTH');
const cookieName = 'medspread_session';
const sessionLifetime = 8 * 60 * 60;
const admin = { username: ADMIN_USERNAME, name: 'Admin', role: 'admin' } as const;

type Session = { patientId: string | null; staffId: string | null; expiresAt: number; lifetime: AbortController; deviceSessionKey: string };
type Identity = Pick<Session, 'patientId' | 'staffId'> & { account: AuthAccount; session: Session };
export type AuthRequest = IncomingMessage & { identity?: Identity };

function patientAccount({ username, name }: Pick<PatientEntity, 'username' | 'name'>): AuthAccount {
  return { username, name, role: 'patient' };
}

function staffAccount({ username, name, jobTitle }: StaffMemberEntity): AuthAccount {
  return { username, name, jobTitle, role: 'staff' };
}

function sessionToken(request: AuthRequest) {
  return request.headers.cookie?.split(';').map((cookie) => cookie.trim())
    .find((cookie) => cookie.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
}

function deviceSessionKey(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

function setSessionCookie(response: ServerResponse, token: string, maxAge: number) {
  response.setHeader('Set-Cookie', `${cookieName}=${token}; Max-Age=${maxAge}; Path=/api; HttpOnly; SameSite=Strict`);
}

@Injectable()
export class AuthService implements OnModuleDestroy {
  // shortcut: sessions are local to this development process, replace with production authentication before serving other users.
  private readonly sessions = new Map<string, Session>();
  private readonly changes: Subscription;

  constructor(
    @Inject(DataSource) private readonly database: DataSource,
    @Inject(DEV_AUTH) readonly development: boolean,
  ) {
    this.changes = myDayChanges(database).subscribe(({ patientId, revoked }) => {
      if (!revoked) return;
      for (const [token, session] of this.sessions) {
        if (patientId === undefined ? session.patientId || session.staffId : session.patientId === patientId) this.revokeToken(token);
      }
    });
  }

  onModuleDestroy() {
    this.changes.unsubscribe();
    for (const token of this.sessions.keys()) this.revokeToken(token);
  }

  async accounts(): Promise<AuthAccount[]> {
    return onConnection(this.database, async () => {
      const order = { name: 'ASC', username: 'ASC' } as const;
      const patients = await this.database.manager.find(PatientEntity, {
        select: { username: true, name: true }, where: { archivedAt: IsNull() }, order,
      });
      const staff = await this.database.manager.find(StaffMemberEntity, { order });
      return [admin, ...staff.map(staffAccount), ...patients.map(patientAccount)];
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
    if (patientId === null && staffId === null) return { account: admin, ...principal };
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

  async signIn(username: string, request: AuthRequest, response: ServerResponse, notificationDeviceToken?: string): Promise<AuthAccount> {
    const patient = username === ADMIN_USERNAME ? null : await this.activePatient({ username });
    const staff = username === ADMIN_USERNAME || patient ? null : await this.findStaff({ username });
    if (username !== ADMIN_USERNAME && !patient && !staff) throw new UnauthorizedException('Invalid credentials.');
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
    setSessionCookie(response, token, sessionLifetime);
    if (patient) return patientAccount(patient);
    return staff ? staffAccount(staff) : admin;
  }

  async signOut(request: AuthRequest, response: ServerResponse) {
    await this.revoke(request);
    setSessionCookie(response, '', 0);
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
