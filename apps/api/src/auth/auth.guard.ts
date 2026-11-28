import type { ServerResponse } from 'node:http';
import {
  createParamDecorator, ForbiddenException, Inject, Injectable, NotFoundException, UnauthorizedException,
  type CanActivate, type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ADMIN_USERNAME } from '../patients/patient-username';
import { AuthService, type AuthRequest } from './auth.service';

const Access = Reflector.createDecorator<'public' | 'session' | 'development' | 'debug' | 'patient' | 'staff' | 'signed-in' | 'admin'>();
export const Public = () => Access('public');
export const SessionLookup = () => Access('session');
export const DevelopmentOnly = () => Access('development');
export const DebugOnly = () => Access('debug');
export const PatientOnly = () => Access('patient');
export const StaffOnly = () => Access('staff');
export const SignedIn = () => Access('signed-in');
export const AdminOnly = () => Access('admin');
export const PatientId = createParamDecorator((_data: unknown, context: ExecutionContext) =>
  context.switchToHttp().getRequest<AuthRequest>().identity?.patientId,
);
export const StaffId = createParamDecorator((_data: unknown, context: ExecutionContext) =>
  context.switchToHttp().getRequest<AuthRequest>().identity?.staffId,
);

function requireLocalOrigin(request: AuthRequest) {
  const { host, origin } = request.headers;
  if (!host || !/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host)
    || (origin !== undefined && origin !== 'http://' + host && origin !== 'https://' + host)) {
    throw new ForbiddenException('Use the local development site.');
  }
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext) {
    const access = this.reflector.getAllAndOverride(Access, [context.getHandler(), context.getClass()]);
    if (access === 'public') return true;
    const http = context.switchToHttp();
    const request = http.getRequest<AuthRequest>();
    const hostedOrigin = this.auth.hostedOrigin;
    if (hostedOrigin && (request.headers.host !== hostedOrigin.host
      || (request.headers.origin !== undefined && request.headers.origin !== hostedOrigin.origin))) {
      throw new ForbiddenException('Use the configured hosted development site.');
    }
    if (access === 'session') return true;
    if (access === 'development') {
      if (!this.auth.development) throw new NotFoundException();
      if (!hostedOrigin) requireLocalOrigin(request);
      return true;
    }
    const identity = await this.auth.identify(request);
    if (!identity) throw new UnauthorizedException();
    if (access === 'admin' || (access === 'debug' && hostedOrigin)) {
      if (identity.account.role !== 'staff' || identity.account.username !== ADMIN_USERNAME) throw new ForbiddenException();
    } else if (access !== 'signed-in' && identity.account.role !== (access === 'patient' ? 'patient' : 'staff')) {
      throw new ForbiddenException();
    }
    if (!hostedOrigin && request.method !== 'GET' && request.method !== 'HEAD') requireLocalOrigin(request);
    request.identity = identity;
    http.getResponse<ServerResponse>().setHeader('Cache-Control', 'no-store');
    return true;
  }
}
