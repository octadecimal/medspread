import type { ServerResponse } from 'node:http';
import {
  createParamDecorator, ForbiddenException, Inject, Injectable, NotFoundException, UnauthorizedException,
  type CanActivate, type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthService, type AuthRequest } from './auth.service';

const Access = Reflector.createDecorator<'public' | 'development' | 'patient' | 'staff'>();
export const Public = () => Access('public');
export const DevelopmentOnly = () => Access('development');
export const PatientOnly = () => Access('patient');
export const StaffOnly = () => Access('staff');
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
    const access = this.reflector.get(Access, context.getHandler());
    if (access === 'public') return true;
    const http = context.switchToHttp();
    const request = http.getRequest<AuthRequest>();
    if (access === 'development') {
      if (!this.auth.development) throw new NotFoundException();
      requireLocalOrigin(request);
      return true;
    }
    const identity = await this.auth.identify(request);
    if (!identity) throw new UnauthorizedException();
    if (identity.account.role !== (access ?? 'admin')) throw new ForbiddenException();
    if (request.method !== 'GET' && request.method !== 'HEAD') requireLocalOrigin(request);
    request.identity = identity;
    http.getResponse<ServerResponse>().setHeader('Cache-Control', 'no-store');
    return true;
  }
}
