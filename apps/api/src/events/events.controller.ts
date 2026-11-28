import { Body, Controller, Get, Inject, Param, Post, Put } from '@nestjs/common';
import { idSchema, parseBody } from '../validation';
import { createEventInput, editEventInput } from './event.validation';
import { EventsService } from './events.service';

@Controller('events')
export class EventsController {
  constructor(@Inject(EventsService) private readonly events: EventsService) {}

  @Get()
  list() {
    return this.events.list();
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.events.get(parseBody(idSchema, id, 'id'));
  }

  @Post()
  create(@Body() body: unknown) {
    return this.events.create(parseBody(createEventInput, body));
  }

  @Put(':id')
  edit(@Param('id') id: string, @Body() body: unknown) {
    return this.events.edit(parseBody(idSchema, id, 'id'), parseBody(editEventInput, body));
  }
}
