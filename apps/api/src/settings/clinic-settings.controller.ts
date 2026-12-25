import { Body, Controller, Get, Inject, Injectable, Put, type OnModuleInit } from '@nestjs/common';
import type { ClinicSettings } from '@medspread/contracts';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { onConnection } from '../database/connection-queue';
import { myDayChanges } from '../days/my-day-changes';
import { sameTimeZone } from '../scheduling/schedule-time';
import { checkUnchanged, localWindow, parseBody } from '../validation';
import { ClinicSettingsEntity, seedClinicSettings } from './clinic-settings.entity';
import { moveClinicPlans } from './move-clinic-plans';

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
const settingsUpdate = settingsInput.extend({ expected: settingsInput.optional() });

function settingsSnapshot({ timezone, windowStart, windowEnd }: ClinicSettingsEntity): ClinicSettings {
  return { timezone, medicationWindow: { start: windowStart, end: windowEnd } };
}

@Injectable()
export class ClinicSettingsService implements OnModuleInit {
  constructor(@Inject(DataSource) private readonly database: DataSource) {}

  onModuleInit() {
    return seedClinicSettings(this.database.manager);
  }

  async get(): Promise<ClinicSettings> {
    return onConnection(this.database, async () => {
      const settings = await this.database.manager.findOneByOrFail(ClinicSettingsEntity, { id: 1 });
      return settingsSnapshot(settings);
    });
  }

  async save(settings: ClinicSettings, expected?: ClinicSettings): Promise<ClinicSettings> {
    return onConnection(this.database, async () => {
      const { manager } = this.database;
      const current = await manager.findOneByOrFail(ClinicSettingsEntity, { id: 1 });
      checkUnchanged(settingsSnapshot(current), expected);
      await this.database.transaction(async (transaction) => {
        if (!sameTimeZone(current.timezone, settings.timezone)) {
          await moveClinicPlans(transaction, current.timezone, settings.timezone);
        }
        await transaction.upsert(ClinicSettingsEntity, {
          id: 1,
          timezone: settings.timezone,
          windowStart: settings.medicationWindow.start,
          windowEnd: settings.medicationWindow.end,
        }, ['id']);
      });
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
    const { expected, ...settings } = parseBody(settingsUpdate, input);
    return this.settings.save(settings, expected);
  }
}
