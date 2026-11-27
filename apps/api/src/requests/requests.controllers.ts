import { Body, Controller, Get, Inject, Param, Post, Put, Req, Sse } from '@nestjs/common';
import { z } from 'zod';
import { PatientId, PatientOnly, StaffId, StaffOnly } from '../auth/auth.guard';
import type { AuthRequest } from '../auth/auth.service';
import { sessionEvents } from '../auth/session-events';
import { idSchema, parseBody } from '../validation';
import { RequestsService } from './requests.service';

const staffInput = z.strictObject({
  name: z.string().trim().min(1).max(120),
  jobTitle: z.string().trim().min(1).max(120),
  idempotencyKey: idSchema,
});
const requestInput = z.strictObject({
  recipientId: idSchema,
  message: z.string().trim().min(1).max(2000),
  idempotencyKey: idSchema,
});
const statusInput = z.strictObject({ status: z.enum(['in-progress', 'completed']) });

@Controller('staff')
export class StaffController {
  constructor(@Inject(RequestsService) private readonly requests: RequestsService) {}

  @Get()
  directory() {
    return this.requests.directory();
  }

  @Post()
  add(@Body() body: unknown) {
    return this.requests.addStaff(parseBody(staffInput, body));
  }

  @Get('requests')
  @StaffOnly()
  assigned(@StaffId() staffId: string) {
    return this.requests.list('recipient_id', staffId);
  }

  @Sse('requests/events')
  @StaffOnly()
  events(@StaffId() staffId: string, @Req() request: AuthRequest) {
    return sessionEvents(request, this.requests.events('recipient_id', staffId));
  }

  @Put('requests/:id')
  @StaffOnly()
  update(@StaffId() staffId: string, @Param('id') id: string, @Body() body: unknown) {
    return this.requests.updateStatus(staffId, parseBody(idSchema, id, 'id'), parseBody(statusInput, body).status);
  }
}

@Controller('me')
export class PatientRequestsController {
  constructor(@Inject(RequestsService) private readonly requests: RequestsService) {}

  @Get('request-recipients')
  @PatientOnly()
  recipients() {
    return this.requests.recipients();
  }

  @Get('requests')
  @PatientOnly()
  history(@PatientId() patientId: string) {
    return this.requests.list('patient_id', patientId);
  }

  @Sse('requests/events')
  @PatientOnly()
  events(@PatientId() patientId: string, @Req() request: AuthRequest) {
    return sessionEvents(request, this.requests.events('patient_id', patientId));
  }

  @Post('requests')
  @PatientOnly()
  send(@PatientId() patientId: string, @Body() body: unknown) {
    return this.requests.send(patientId, parseBody(requestInput, body));
  }
}
