import { Body, Controller, Get, Inject, Param, Post, Put, Req, Sse } from '@nestjs/common';
import { replacementMeals, type CareRequestInput, type IdempotentWrite } from '@medspread/contracts';
import { z } from 'zod';
import { PatientId, PatientOnly, StaffId, StaffOnly } from '../auth/auth.guard';
import type { AuthRequest } from '../auth/auth.service';
import { sessionEvents } from '../auth/session-events';
import { localDate } from '../patients/patient.validation';
import { idSchema, parseBody } from '../validation';
import { RequestsService } from './requests.service';

const staffInput = z.strictObject({
  name: z.string().trim().min(1).max(120),
  jobTitle: z.string().trim().min(1).max(120),
  idempotencyKey: idSchema,
});
const messageInput = z.strictObject({
  recipientId: idSchema,
  message: z.string().trim().min(1).max(2000),
  idempotencyKey: idSchema,
});
const mealInput = z.strictObject({
  mealDate: localDate,
  meal: z.enum(replacementMeals),
  notes: z.string().trim().max(2000).default(''),
  idempotencyKey: idSchema,
});
const visitorInput = z.strictObject({
  visitorName: z.string().trim().min(1).max(120),
  relation: z.string().trim().min(1).max(120),
  over18: z.boolean(),
});
const singleVisitorInput = visitorInput.extend({ idempotencyKey: idSchema });
const visitationInput = z.strictObject({ visitors: z.array(visitorInput).min(1), idempotencyKey: idSchema });
const statusInput = z.strictObject({ status: z.enum(['in-progress', 'completed', 'approved', 'rejected']) });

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

  @Get('requests/all')
  @StaffOnly()
  inbox(@StaffId() staffId: string) {
    return this.requests.list('staff', staffId);
  }

  @Get('requests')
  @StaffOnly()
  assigned(@StaffId() staffId: string) {
    return this.requests.list('recipient_id', staffId);
  }

  @Sse('requests/all/events')
  @StaffOnly()
  events(@StaffId() staffId: string, @Req() request: AuthRequest) {
    return sessionEvents(request, this.requests.events('staff', staffId));
  }

  @Sse('requests/events')
  @StaffOnly()
  assignedEvents(@StaffId() staffId: string, @Req() request: AuthRequest) {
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
    return this.requests.list('patient_id', patientId, true);
  }

  @Get('requests/all')
  @PatientOnly()
  allRequests(@PatientId() patientId: string) {
    return this.requests.list('patient_id', patientId);
  }

  @Get('requests/meal-defaults')
  @PatientOnly()
  mealDefaults() {
    return this.requests.mealDefaults();
  }

  @Sse('requests/events')
  @PatientOnly()
  events(@PatientId() patientId: string, @Req() request: AuthRequest) {
    return sessionEvents(request, this.requests.events('patient_id', patientId));
  }

  @Post('requests')
  @PatientOnly()
  send(@PatientId() patientId: string, @Body() body: unknown) {
    const input = typeof body !== 'object' || body === null ? messageInput
      : 'visitors' in body ? visitationInput
        : 'visitorName' in body ? singleVisitorInput
          : 'meal' in body ? mealInput : messageInput;
    return this.requests.send(patientId, parseBody<CareRequestInput & IdempotentWrite>(input, body));
  }
}
