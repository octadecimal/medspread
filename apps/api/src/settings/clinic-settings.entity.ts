import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('clinic_settings')
export class ClinicSettingsEntity {
  @PrimaryColumn('integer') id!: number;
  @Column('text') timezone!: string;
  @Column('text', { name: 'window_start' }) windowStart!: string;
  @Column('text', { name: 'window_end' }) windowEnd!: string;
}
