import type { ServerResponse } from 'node:http';
import type { AuthAccount } from '@medspread/contracts';
import { Body, Controller, Get, Header, HttpCode, Inject, NotFoundException, Post, Req, Res } from '@nestjs/common';
import { z } from 'zod';
import { deviceTokenSchema, parseBody } from '../validation';
import { DevelopmentOnly, SessionLookup } from './auth.guard';
import { AuthService, type AuthRequest } from './auth.service';

const loginInput = z.strictObject({ username: z.string().min(1), password: z.string().max(1024), notificationDeviceToken: deviceTokenSchema.optional() });

@Controller('auth')
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  @Get('accounts')
  @DevelopmentOnly()
  @Header('Cache-Control', 'no-store')
  accounts() {
    if (this.auth.hostedOrigin) throw new NotFoundException();
    return this.auth.accounts();
  }

  @Get('session')
  @SessionLookup()
  @Header('Cache-Control', 'no-store')
  async session(@Req() request: AuthRequest, @Res() response: { json: (account: AuthAccount | null) => void }) {
    response.json((await this.auth.identify(request))?.account ?? null);
  }

  @Post('login')
  @DevelopmentOnly()
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  login(@Body() body: unknown, @Req() request: AuthRequest, @Res({ passthrough: true }) response: ServerResponse) {
    const { username, password, notificationDeviceToken } = parseBody(loginInput, body);
    return this.auth.signIn(username, password, request, response, notificationDeviceToken);
  }

  @Post('logout')
  @DevelopmentOnly()
  @HttpCode(204)
  logout(@Req() request: AuthRequest, @Res({ passthrough: true }) response: ServerResponse) {
    return this.auth.signOut(request, response);
  }
}
