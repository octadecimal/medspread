import { Body, ConflictException, Controller, Delete, Get, HttpCode, Inject, Post, Put, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { DebugOnly, PatientId, PatientOnly, SignedIn } from '../auth/auth.guard';
import type { AuthRequest } from '../auth/auth.service';
import { deviceTokenSchema, idSchema, parseBody } from '../validation';
import { NotificationsService, toLegacyPreferences } from './notifications.service';

const legacyPreferencesInput = z.strictObject({ upcoming: z.boolean(), closing: z.boolean() });
const preferencesInput = z.strictObject({ scheduledDoses: z.boolean(), upcomingGroups: z.boolean(), closing: z.boolean() });
const deviceInput = z.strictObject({ token: deviceTokenSchema, username: z.string().min(1).max(200).optional() });
function sessionDevice(request: AuthRequest, body: unknown) {
  const { username, token } = parseBody(deviceInput, body);
  const { account, session } = request.identity!;
  if (username !== undefined && username !== account.username) throw new ConflictException('This account has changed.');
  return { session, token };
}
const testInput = z.union([
  z.strictObject({ patientId: idSchema, kind: z.enum(['medication', 'ready', 'group', 'closing', 'request-updated']) }),
  z.strictObject({ staffId: idSchema, kind: z.literal('request-assigned') }),
]);

@Controller('me/notifications')
export class NotificationsController {
  constructor(@Inject(NotificationsService) private readonly notifications: NotificationsService) {}

  @Get()
  @PatientOnly()
  get(@PatientId() patientId: string) {
    return this.notifications.preferences(patientId).then(toLegacyPreferences);
  }

  @Put()
  @PatientOnly()
  update(@PatientId() patientId: string, @Body() body: unknown) {
    return this.notifications.updatePreferences(patientId, parseBody(legacyPreferencesInput, body)).then(toLegacyPreferences);
  }

  @Get('preferences')
  @PatientOnly()
  getPreferences(@PatientId() patientId: string) {
    return this.notifications.preferences(patientId);
  }

  @Put('preferences')
  @PatientOnly()
  updatePreferences(@PatientId() patientId: string, @Body() body: unknown) {
    return this.notifications.updatePreferences(patientId, parseBody(preferencesInput, body));
  }

  @Post('device')
  @HttpCode(204)
  @SignedIn()
  register(@Req() request: AuthRequest, @Body() body: unknown) {
    const { session, token } = sessionDevice(request, body);
    return this.notifications.registerDevice(session, token);
  }

  @Delete('device')
  @HttpCode(204)
  @SignedIn()
  unregister(@Req() request: AuthRequest, @Body() body: unknown) {
    const { session, token } = sessionDevice(request, body);
    return this.notifications.unregisterDevice(session.deviceSessionKey, token);
  }
}

@Controller('debug/notifications')
@DebugOnly()
export class DebugNotificationsController {
  constructor(@Inject(NotificationsService) private readonly notifications: NotificationsService) {}

  @Get('recipients')
  recipients(@Query('role') role?: string) {
    return this.notifications.recipients(role === 'staff' ? 'staff' : 'patient');
  }

  @Post('preview')
  @HttpCode(200)
  preview(@Body() body: unknown) {
    return this.notifications.previewTest(parseBody(testInput, body));
  }

  @Post('send')
  @HttpCode(200)
  send(@Body() body: unknown) {
    return this.notifications.sendTest(parseBody(testInput, body));
  }
}
