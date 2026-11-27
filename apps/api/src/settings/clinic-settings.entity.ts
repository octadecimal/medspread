import { Column, Entity, PrimaryColumn, type EntityManager } from 'typeorm';

@Entity('clinic_settings')
export class ClinicSettingsEntity {
  @PrimaryColumn('integer') id!: number;
  @Column('text') timezone!: string;
  @Column('text', { name: 'window_start' }) windowStart!: string;
  @Column('text', { name: 'window_end' }) windowEnd!: string;
}

export async function seedClinicSettings(manager: EntityManager): Promise<void> {
  await manager.query(`
    INSERT INTO clinic_settings (id, timezone, window_start, window_end)
    VALUES (1, 'America/Los_Angeles', '06:00', '22:00')
    ON CONFLICT(id) DO NOTHING
  `);
}
