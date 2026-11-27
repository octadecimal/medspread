import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put } from '@nestjs/common';
import { idSchema, parseBody } from '../validation';
import { medicationInput, meetingInput } from './catalog.validation';
import { MedicationsService } from './medications.service';
import { MeetingsService } from './meetings.service';

@Controller('medications')
export class MedicationsController {
  constructor(@Inject(MedicationsService) private readonly medications: MedicationsService) {}

  @Get()
  list() {
    return this.medications.list();
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.medications.get(parseBody(idSchema, id, 'id'));
  }

  @Post()
  create(@Body() body: unknown) {
    return this.medications.create(parseBody(medicationInput, body));
  }

  @Put(':id')
  update(@Param('id') id: string, @Body() body: unknown) {
    const { expected, ...input } = parseBody(medicationInput.safeExtend({ expected: medicationInput.optional() }), body);
    return this.medications.update(parseBody(idSchema, id, 'id'), input, expected);
  }

  @Delete(':id')
  @HttpCode(204)
  archive(@Param('id') id: string) {
    return this.medications.archive(parseBody(idSchema, id, 'id'));
  }
}

@Controller('meetings')
export class MeetingsController {
  constructor(@Inject(MeetingsService) private readonly meetings: MeetingsService) {}

  @Get()
  list() {
    return this.meetings.list();
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.meetings.get(parseBody(idSchema, id, 'id'));
  }

  @Post()
  create(@Body() body: unknown) {
    return this.meetings.create(parseBody(meetingInput, body));
  }

  @Put(':id')
  update(@Param('id') id: string, @Body() body: unknown) {
    const { expected, ...input } = parseBody(meetingInput.extend({ expected: meetingInput.optional() }), body);
    return this.meetings.update(parseBody(idSchema, id, 'id'), input, expected);
  }

  @Delete(':id')
  @HttpCode(204)
  archive(@Param('id') id: string) {
    return this.meetings.archive(parseBody(idSchema, id, 'id'));
  }
}
