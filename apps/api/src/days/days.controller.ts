import { Body, Controller, Get, Inject, Param, Post, Put, Query } from '@nestjs/common';
import { createInput, dayInput, localDate } from '../patients/patient.validation';
import { idSchema, parseBody } from '../validation';
import { DaysService } from './days.service';

@Controller()
export class DaysController {
  constructor(@Inject(DaysService) private readonly days: DaysService) {}

  @Get('patient-day-summaries')
  summaries(@Query('date') date: unknown, @Query('patientId') patientId: unknown) {
    return this.days.summaries(parseBody(localDate, date, 'date'), parseBody(idSchema.optional(), patientId, 'patientId'));
  }

  @Get('patients/:id/days/:date')
  get(@Param('id') id: string, @Param('date') date: string) {
    return this.days.get({ patientId: parseBody(idSchema, id, 'patientId'), date: parseBody(localDate, date, 'date') });
  }

  @Get('days/:id')
  getById(@Param('id') id: string) {
    return this.days.get({ id: parseBody(idSchema, id, 'dayId') });
  }

  @Post('patients/:id/days/:date')
  create(@Param('id') id: string, @Param('date') date: string, @Body() body: unknown) {
    return this.days.create(parseBody(idSchema, id, 'patientId'), parseBody(localDate, date, 'date'), parseBody(createInput, body));
  }

  @Put('patients/:id/days/:date')
  update(@Param('id') id: string, @Param('date') date: string, @Body() body: unknown) {
    return this.days.update(parseBody(idSchema, id, 'patientId'), parseBody(localDate, date, 'date'), parseBody(dayInput, body));
  }
}
