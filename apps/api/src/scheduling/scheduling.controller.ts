import { Body, Controller, HttpCode, Inject, Param, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { versionedInput } from '../patients/patient.validation';
import { exactInstant, idSchema, localTime, parseBody } from '../validation';
import { SchedulingService } from './scheduling.service';

const applyInput = versionedInput.extend({ proposalId: idSchema });
const previewInput = versionedInput.extend({
  scheduleFrom: exactInstant.exactOptional(), remainingOnly: z.boolean().exactOptional(), administrationEventId: idSchema.exactOptional(),
  overrides: z.strictObject({
    meeting: z.strictObject({ assignmentId: idSchema, startTime: localTime }).exactOptional(),
    pin: z.strictObject({ obligationId: idSchema, pinnedAt: exactInstant }).exactOptional(),
  }).refine(({ meeting, pin }) => Boolean(meeting || pin), { message: 'Choose a group move or a dose pin.' }).exactOptional(),
}).refine((request) => !request.administrationEventId || (request.scheduleFrom === undefined && request.overrides === undefined),
  { message: 'A dose-triggered update uses the saved day settings.' });
const pinInput = versionedInput.extend({
  pinnedAt: z.iso.datetime({ offset: true }).transform((time) => new Date(time).toISOString()).nullable(),
});

@Controller('days/:id')
export class SchedulingController {
  constructor(@Inject(SchedulingService) private readonly scheduling: SchedulingService) {}

  @Post('schedule-preview')
  preview(@Param('id') id: string, @Body() body: unknown) {
    return this.scheduling.preview(parseBody(idSchema, id, 'dayId'), parseBody(previewInput, body));
  }

  @Post('schedule-apply')
  @HttpCode(200)
  apply(@Param('id') id: string, @Body() body: unknown) {
    return this.scheduling.apply(parseBody(idSchema, id, 'dayId'), parseBody(applyInput, body));
  }

  @Put('doses/:doseId/pin')
  pin(@Param('id') id: string, @Param('doseId') doseId: string, @Body() body: unknown) {
    return this.scheduling.pin(parseBody(idSchema, id, 'dayId'), parseBody(idSchema, doseId, 'doseId'), parseBody(pinInput, body));
  }
}
