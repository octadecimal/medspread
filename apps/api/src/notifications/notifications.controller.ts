import { Body, Controller, Delete, Get, HttpCode, Inject, Post, Put, Req } from '@nestjs/common';
import { z } from 'zod';
import { PatientId, PatientOnly } from '../auth/auth.guard';
import type { AuthRequest } from '../auth/auth.service';
import { deviceTokenSchema, idSchema, parseBody } from '../validation';
import { NotificationsService, toLegacyPreferences } from './notifications.service';

const legacyPreferencesInput = z.strictObject({ upcoming: z.boolean(), closing: z.boolean() });
const preferencesInput = z.strictObject({ scheduledDoses: z.boolean(), upcomingGroups: z.boolean(), closing: z.boolean() });
const deviceInput = z.strictObject({ token: deviceTokenSchema });
const testInput = z.strictObject({ patientId: idSchema, kind: z.enum(['medication', 'ready', 'group', 'closing']) });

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
  @PatientOnly()
  register(@PatientId() patientId: string, @Req() request: AuthRequest, @Body() body: unknown) {
    return this.notifications.registerDevice(patientId, request.identity!.session, parseBody(deviceInput, body).token);
  }

  @Delete('device')
  @HttpCode(204)
  @PatientOnly()
  unregister(@PatientId() patientId: string, @Body() body: unknown) {
    return this.notifications.unregisterDevice(patientId, parseBody(deviceInput, body).token);
  }
}

@Controller('debug/notifications')
export class DebugNotificationsController {
  constructor(@Inject(NotificationsService) private readonly notifications: NotificationsService) {}

  @Get('recipients')
  recipients() {
    return this.notifications.recipients();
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
