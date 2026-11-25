import { Module } from '@nestjs/common';
import { ScheduleActuals } from './schedule-actuals';
import { SchedulingController } from './scheduling.controller';
import { SchedulingService } from './scheduling.service';

@Module({
  controllers: [SchedulingController],
  providers: [SchedulingService, ScheduleActuals],
})
export class SchedulingModule {}
