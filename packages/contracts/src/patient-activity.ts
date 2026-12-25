import type { AdministrationEvent, AdministrationStatus, ReplacementMeal, RequestStatus, VisitorRequest } from './index';

export type ScheduleActivityAction =
  | 'medication-changed' | 'group-changed' | 'medication-window-changed' | 'inherited-settings-refreshed'
  | 'schedule-applied' | 'schedule-generated' | 'dose-pinned' | 'dose-unpinned';

type ActivityEntry = { id: string; recordedAt: string };

export type PatientActivityEntry = ActivityEntry & (
  | { kind: 'schedule'; action: ScheduleActivityAction; dayDate: string; obligationId: string | null }
  | {
    kind: 'administration'; eventKind: AdministrationEvent['kind']; dayDate: string; timezone: string;
    obligationId: string; status: AdministrationStatus; occurredAt: string | null; staffDisplayName: string;
    medicationName: string | null; ordinal: number;
  }
  | { kind: 'meal-request'; meal: ReplacementMeal; mealDate: string; notes: string | null; status: RequestStatus }
  | { kind: 'message-request'; message: string; status: RequestStatus }
  | { kind: 'visitor-request'; visitors: readonly Pick<VisitorRequest, 'id' | 'visitorName' | 'relation' | 'over18' | 'status'>[] }
);

export type PatientActivityPage = { entries: PatientActivityEntry[]; hasMore: boolean };
