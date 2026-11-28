import type { IdempotentWrite, MeetingInput, VersionedWrite, Weekday } from './index';

export type EventAudience = { kind: 'clinic' } | { kind: 'patients'; patientIds: readonly string[] };
export type EventSchedule = { kind: 'once'; date: string }
  | { kind: 'weekly'; startDate: string; weekdays: readonly Weekday[] }
  | { kind: 'monthly'; startDate: string };
export type EventDetails = Pick<MeetingInput, 'name' | 'startTime' | 'durationMinutes'>;
export type EventDefinition = EventDetails & { audience: EventAudience; schedule: EventSchedule };
export type EventOccurrence = EventDetails & { audience: EventAudience };
export interface EventRevision { version: number; effectiveDate: string; definition: EventDefinition | null }
export interface EventException { date: string; version: number; occurrence: EventOccurrence | null }
export interface ScheduledEvent { id: string; version: number; revisions: readonly EventRevision[]; exceptions: readonly EventException[] }
export type CreateScheduledEvent = IdempotentWrite & { definition: EventDefinition };
export type EditScheduledEvent = VersionedWrite & (
  | { scope: 'future'; date: string; definition: EventDefinition | null }
  | { scope: 'occurrence'; date: string; occurrence: EventOccurrence | null }
);
