import { groupAttendanceStatuses } from '@medspread/contracts';
import { Body, Controller, Get, Inject, Param, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { StaffOnly } from '../auth/auth.guard';
import { createInput, localDate } from '../patients/patient.validation';
import { idSchema, parseBody } from '../validation';
import { GroupAttendanceService } from './group-attendance.service';

const attendanceInput = createInput.extend({
  sessionId: z.hash('sha256'),
  expectedDayVersion: z.int().positive(),
  expectedVersion: z.int().nonnegative(),
  status: z.enum(groupAttendanceStatuses),
});

@Controller('staff/groups')
export class GroupAttendanceController {
  constructor(@Inject(GroupAttendanceService) private readonly attendance: GroupAttendanceService) {}

  @Get()
  @StaffOnly()
  groups(@Query('date') date: unknown) {
    return this.attendance.list(parseBody(localDate, date, 'date'));
  }

  @Put('assignments/:assignmentId/attendance')
  @StaffOnly()
  save(@Param('assignmentId') assignmentId: string, @Body() body: unknown) {
    return this.attendance.save(parseBody(idSchema, assignmentId, 'assignmentId'), parseBody(attendanceInput, body));
  }
}
