import { Body, Controller, Get, Inject, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { StaffOnly } from '../auth/auth.guard';
import { localDate, versionedInput } from '../patients/patient.validation';
import { exactInstant, idSchema, parseBody } from '../validation';
import { AdministrationService } from './administration.service';

const receivingDays = z.array(z.strictObject({ date: localDate, version: z.int().positive().nullable() })).max(3)
  .refine((days) => new Set(days.map(({ date }) => date)).size === days.length, 'Use one revision per receiving date.')
  .transform((days) => days.toSorted((a, b) => a.date.localeCompare(b.date)));
const reason = z.string().trim().max(2000).nullable().transform((value) => value ?? '').default('');
const base = versionedInput.extend({
  staffDisplayName: z.string().trim().max(200).default(''),
  expectedReceivingDays: receivingDays.default([]),
  acknowledgeCancellation: z.boolean().default(false),
  confirmPinnedCancellation: z.boolean().default(false),
});
const nonGiven = { occurredAt: z.null().exactOptional(), reason };
const given = { status: z.literal('given'), occurredAt: exactInstant };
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

  @Get('staff/handoff/corrections')
  @StaffOnly()
  handoffCorrections(@Query('since') since: unknown) {
    return this.administration.handoffCorrections(parseBody(exactInstant, since, 'since'));
  }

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
