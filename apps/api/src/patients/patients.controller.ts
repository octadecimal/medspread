import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put } from '@nestjs/common';
import { idSchema, parseBody } from '../validation';
import { assignmentInput, localDate, newPatientInput, regimenInput, updatePatientInput, versionedInput } from './patient.validation';
import { PatientsService } from './patients.service';

@Controller('patients')
export class PatientsController {
  constructor(@Inject(PatientsService) private readonly patients: PatientsService) {}

  @Get()
  list() {
    return this.patients.list();
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.patients.get(parseBody(idSchema, id, 'patientId'));
  }

  @Post()
  create(@Body() body: unknown) {
    return this.patients.create(parseBody(newPatientInput, body));
  }

  @Put(':id')
  update(@Param('id') id: string, @Body() body: unknown) {
    return this.patients.update(parseBody(idSchema, id, 'patientId'), parseBody(updatePatientInput, body));
  }

  @Post(':id/archive')
  @HttpCode(200)
  archive(@Param('id') id: string, @Body() body: unknown) {
    return this.patients.archive(parseBody(idSchema, id, 'patientId'), parseBody(versionedInput, body));
  }

  @Get(':id/regimen/:date')
  regimen(@Param('id') id: string, @Param('date') date: string) {
    return this.patients.regimen(parseBody(idSchema, id, 'patientId'), parseBody(localDate, date, 'date'));
  }

  @Put(':id/regimen/:date')
  editRegimen(@Param('id') id: string, @Param('date') date: string, @Body() body: unknown) {
    return this.patients.editRegimen(parseBody(idSchema, id, 'patientId'), parseBody(localDate, date, 'date'), parseBody(regimenInput, body));
  }

  @Get(':id/meetings/:date')
  meetings(@Param('id') id: string, @Param('date') date: string) {
    return this.patients.meetings(parseBody(idSchema, id, 'patientId'), parseBody(localDate, date, 'date'));
  }

  @Put(':id/meetings/:date')
  editMeetings(@Param('id') id: string, @Param('date') date: string, @Body() body: unknown) {
    return this.patients.editMeetings(parseBody(idSchema, id, 'patientId'), parseBody(localDate, date, 'date'), parseBody(assignmentInput, body));
  }
}
