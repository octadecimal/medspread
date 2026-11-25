import { Body, Controller, Get, Inject, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { localDate, versionedInput } from '../patients/patient.validation';
import { idSchema, parseBody } from '../validation';
import { AdministrationService } from './administration.service';

const receivingDays = z.array(z.strictObject({ date: localDate, version: z.int().positive().nullable() })).max(3)
  .refine((days) => new Set(days.map(({ date }) => date)).size === days.length, 'Use one revision per receiving date.')
  .transform((days) => days.toSorted((a, b) => a.date.localeCompare(b.date)));
const reason = z.string().trim().max(2000).nullable().transform((value) => value ?? '').default('');
const instant = z.iso.datetime({ offset: true })
  .refine((time) => /T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(time)
    && Number.isFinite(Date.parse(time)), 'Use an exact timestamp with seconds, up to three fractional digits, and an offset.')
  .transform((time) => new Date(time).toISOString());
const base = versionedInput.extend({
  staffDisplayName: z.string().trim().max(200).default(''),
  expectedReceivingDays: receivingDays.default([]),
  acknowledgeCancellation: z.boolean().default(false),
  confirmPinnedCancellation: z.boolean().default(false),
});
const nonGiven = { occurredAt: z.null().optional(), reason };
const given = { status: z.literal('given'), occurredAt: instant };
const outcomes = base.extend({ ...nonGiven, status: z.enum(['delayed', 'missed', 'refused']) });
const recordInput = z.discriminatedUnion('status', [
  base.extend({ ...given, reason }),
  outcomes,
]);
const correctionInput = z.discriminatedUnion('status', [
  base.extend({ ...given, reason }),
  outcomes,
  base.extend({ ...nonGiven, status: z.literal('pending') }),
]);

@Controller()
export class AdministrationController {
  constructor(@Inject(AdministrationService) private readonly administration: AdministrationService) {}

  @Get('doses/:id/events')
  history(@Param('id') id: string) {
    return this.administration.history(parseBody(idSchema, id, 'obligationId'));
  }

  @Post('doses/:id/events')
  record(@Param('id') id: string, @Body() body: unknown) {
    return this.administration.record(parseBody(idSchema, id, 'obligationId'), parseBody(recordInput, body));
  }

  @Post('events/:id/corrections')
  correct(@Param('id') id: string, @Body() body: unknown) {
    return this.administration.correct(parseBody(idSchema, id, 'eventId'), parseBody(correctionInput, body));
  }
}
