import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AuthAccount } from '@medspread/contracts';
import { Inject, Injectable, UnauthorizedException, type OnModuleDestroy } from '@nestjs/common';
import type { Subscription } from 'rxjs';
import { DataSource, IsNull } from 'typeorm';
import { onConnection } from '../database/connection-queue';
import { myDayChanges } from '../days/my-day-changes';
import { PatientEntity } from '../patients/patient.entities';
import { ADMIN_USERNAME } from '../patients/patient-username';

export const DEV_AUTH = Symbol('DEV_AUTH');
const cookieName = 'medspread_session';
const sessionLifetime = 8 * 60 * 60;
const admin = { username: ADMIN_USERNAME, name: 'Admin', role: 'admin' } as const;

type Session = { patientId: string | null; expiresAt: number; lifetime: AbortController };
type Identity = { account: AuthAccount; patientId: string | null; session: Session };
export type AuthRequest = IncomingMessage & { identity?: Identity };

function patientAccount({ username, name }: Pick<PatientEntity, 'username' | 'name'>): AuthAccount {
  return { username, name, role: 'patient' };
}

function sessionToken(request: AuthRequest) {
  return request.headers.cookie?.split(';').map((cookie) => cookie.trim())
    .find((cookie) => cookie.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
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
        if (session.patientId !== null && (patientId === undefined || session.patientId === patientId)) this.revokeToken(token);
      }
    });
  }

  onModuleDestroy() {
    this.changes.unsubscribe();
    for (const token of this.sessions.keys()) this.revokeToken(token);
  }

  async accounts(): Promise<AuthAccount[]> {
    const patients = await onConnection(this.database, () => this.database.manager.find(PatientEntity, {
      select: { username: true, name: true }, where: { archivedAt: IsNull() }, order: { name: 'ASC', username: 'ASC' },
    }));
    return [admin, ...patients.map(patientAccount)];
  }

  async identify(request: AuthRequest): Promise<Identity | null> {
    const token = sessionToken(request);
    if (!this.development || !token) return null;
    const session = this.sessions.get(token);
    if (!session) return null;
    if (!this.isActive(token, session)) return null;
    if (session.patientId === null) return { account: admin, patientId: null, session };
    const patient = await this.activePatient({ id: session.patientId });
    if (patient && this.isActive(token, session)) return { account: patientAccount(patient), patientId: patient.id, session };
    this.revokeToken(token);
    return null;
  }

  async signIn(username: string, request: AuthRequest, response: ServerResponse): Promise<AuthAccount> {
    const patient = username === ADMIN_USERNAME ? null : await this.activePatient({ username });
    if (username !== ADMIN_USERNAME && !patient) throw new UnauthorizedException('Invalid credentials.');
    this.revoke(request);
    const now = performance.now();
    for (const [token, { expiresAt }] of this.sessions) {
      if (expiresAt <= now) this.revokeToken(token);
    }
    const token = randomBytes(32).toString('hex');
    this.sessions.set(token, {
      patientId: patient?.id ?? null, expiresAt: now + sessionLifetime * 1000, lifetime: new AbortController(),
    });
    setSessionCookie(response, token, sessionLifetime);
    return patient ? patientAccount(patient) : admin;
  }

  signOut(request: AuthRequest, response: ServerResponse) {
    this.revoke(request);
    setSessionCookie(response, '', 0);
  }

  private revoke(request: AuthRequest) {
    const token = sessionToken(request);
    if (token) this.revokeToken(token);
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
}
