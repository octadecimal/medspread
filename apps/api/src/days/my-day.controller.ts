import { Controller, Get, Header, Inject } from '@nestjs/common';
import { PatientId, PatientOnly } from '../auth/auth.guard';
import { MyDayService } from './my-day.service';

@Controller('me/day')
export class MyDayController {
  constructor(@Inject(MyDayService) private readonly myDay: MyDayService) {}

  @Get()
  @PatientOnly()
  @Header('Cache-Control', 'no-store')
  day(@PatientId() patientId: string) {
    return this.myDay.today(patientId);
  }
}
