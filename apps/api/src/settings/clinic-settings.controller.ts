import { Body, Controller, Get, Inject, Injectable, Put, type OnModuleInit } from '@nestjs/common';
import type { ClinicSettings } from '@medspread/contracts';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { onConnection } from '../database/connection-queue';
import { myDayChanges } from '../days/my-day-changes';
import { localWindow, parseBody } from '../validation';
import { ClinicSettingsEntity, seedClinicSettings } from './clinic-settings.entity';

const settingsInput = z.strictObject({
  timezone: z.string().trim().refine((timezone) => {
    if (timezone !== 'UTC' && timezone !== 'GMT' && !timezone.includes('/')) return false;
    try {
      new Intl.DateTimeFormat('en', { timeZone: timezone });
      return true;
    } catch {
      return false;
    }
  }, 'Enter an IANA timezone such as America/Los_Angeles or UTC.'),
  medicationWindow: localWindow,
}) satisfies z.ZodType<ClinicSettings>;

@Injectable()
export class ClinicSettingsService implements OnModuleInit {
  constructor(@Inject(DataSource) private readonly database: DataSource) {}

  onModuleInit() {
    return seedClinicSettings(this.database.manager);
  }

  async get(): Promise<ClinicSettings> {
    return onConnection(this.database, async () => {
      const settings = await this.database.manager.findOneByOrFail(ClinicSettingsEntity, { id: 1 });
      return { timezone: settings.timezone, medicationWindow: { start: settings.windowStart, end: settings.windowEnd } };
    });
  }

  async save(settings: ClinicSettings): Promise<ClinicSettings> {
    return onConnection(this.database, async () => {
      await this.database.manager.upsert(ClinicSettingsEntity, {
        id: 1,
        timezone: settings.timezone,
        windowStart: settings.medicationWindow.start,
        windowEnd: settings.medicationWindow.end,
      }, ['id']);
      myDayChanges(this.database).next({});
      return settings;
    });
  }
}

@Controller('clinic-settings')
export class ClinicSettingsController {
  constructor(@Inject(ClinicSettingsService) private readonly settings: ClinicSettingsService) {}

  @Get()
  get() {
    return this.settings.get();
  }

  @Put()
  save(@Body() input: unknown) {
    return this.settings.save(parseBody(settingsInput, input));
  }
}
