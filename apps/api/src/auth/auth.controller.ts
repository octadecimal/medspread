import type { ServerResponse } from 'node:http';
import { newPasswordMaxLength, newPasswordMinLength, type AuthAccount } from '@medspread/contracts';
import { Body, Controller, Get, Header, HttpCode, Inject, NotFoundException, Post, Put, Req, Res } from '@nestjs/common';
import { z } from 'zod';
import { deviceTokenSchema, parseBody } from '../validation';
import { AdminOnly, DevelopmentOnly, SessionLookup, SignedIn } from './auth.guard';
import { AuthService, type AuthRequest } from './auth.service';

const loginInput = z.strictObject({ username: z.string().min(1), password: z.string().max(1024), notificationDeviceToken: deviceTokenSchema.optional() });

const newPassword = z.string().min(newPasswordMinLength).max(newPasswordMaxLength);
const changePasswordInput = z.strictObject({ currentPassword: z.string().min(1).max(newPasswordMaxLength), newPassword });
const resetPasswordInput = z.strictObject({ username: z.string().min(1), newPassword });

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

  @Put('password')
  @SignedIn()
  @HttpCode(204)
  changePassword(@Body() body: unknown, @Req() request: AuthRequest) {
    const { currentPassword, newPassword } = parseBody(changePasswordInput, body);
    return this.auth.changePassword(request, currentPassword, newPassword);
  }

  @Get('password/accounts')
  @AdminOnly()
  passwordAccounts() {
    return this.auth.accounts(false);
  }

  @Put('password/reset')
  @AdminOnly()
  @HttpCode(204)
  resetPassword(@Body() body: unknown, @Req() request: AuthRequest) {
    const { username, newPassword } = parseBody(resetPasswordInput, body);
    return this.auth.resetPassword(request, username, newPassword);
  }

  @Post('logout')
  @DevelopmentOnly()
  @HttpCode(204)
  logout(@Req() request: AuthRequest, @Res({ passthrough: true }) response: ServerResponse) {
    return this.auth.signOut(request, response);
  }
}
