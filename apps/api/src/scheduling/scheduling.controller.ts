import { Body, Controller, HttpCode, Inject, Param, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { versionedInput } from '../patients/patient.validation';
import { idSchema, parseBody } from '../validation';
import { SchedulingService } from './scheduling.service';

const applyInput = versionedInput.extend({ proposalId: idSchema });
const pinInput = versionedInput.extend({
  pinnedAt: z.iso.datetime({ offset: true }).transform((time) => new Date(time).toISOString()).nullable(),
});

@Controller('days/:id')
export class SchedulingController {
  constructor(@Inject(SchedulingService) private readonly scheduling: SchedulingService) {}

  @Post('schedule-preview')
  preview(@Param('id') id: string, @Body() body: unknown) {
    return this.scheduling.preview(parseBody(idSchema, id, 'dayId'), parseBody(versionedInput, body));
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
