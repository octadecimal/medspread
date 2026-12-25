import type { EventDefinition, EventException, EventOccurrence, EventRevision } from './events';

export interface WebPushConfig {
  apiKey: string;
  appId: string;
  projectId: string;
  messagingSenderId: string;
  vapidKey: string;
}

export interface RuntimeConfig {
  allowFutureAdministrations: boolean;
  debugTools: boolean;
  hostedDebug: boolean;
  webPush?: WebPushConfig;
}

export interface LocalWindow {
  start: string;
  end: string;
}

export interface ClinicSettings {
  timezone: string;
  medicationWindow: LocalWindow;
}

export interface MedicationSeparation {
  medicationId: string;
  minimumMinutes: number;
}

export type WindowTimingPreference = 'any' | 'prefer-start';

export interface MedicationInput {
  name: string;
  strengthForm: string;
  doseInstructions: string;
  requiredCount: number;
  dailyMaximum: number;
  allowedWindows: LocalWindow[];
  /** Catalog default or effective solver preference. Legacy assignment copies do not set an override. */
  windowTimingPreference?: WindowTimingPreference;
  fixedTimes: string[];
  minIntervalMinutes: number | null;
  maxIntervalMinutes: number | null;
  separations: MedicationSeparation[];
}

export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface MeetingInput {
  /** ISO weekdays, Monday (1) through Sunday (7). Omit for every day. */
  weekdays?: Weekday[];
  name: string;
  startTime: string;
  durationMinutes: number;
}

export interface CatalogRecord {
  id: string;
  archivedAt: string | null;
}

export type Medication = MedicationInput & CatalogRecord;
export type Meeting = MeetingInput & CatalogRecord;

export interface FieldError {
  field: string;
  message: string;
}

export interface ValidationError {
  statusCode: 400;
  errors: FieldError[];
}

export type AuthAccount = {
  username: string;
  name: string;
} & ({ role: 'patient' } | { role: 'staff'; jobTitle: string });

export type AuthAccountChoice = AuthAccount & { requiresPassword?: true };

export const newPasswordMinLength = 8;
export const newPasswordMaxLength = 1024;

export interface RequestRecipient {
  id: string;
  name: string;
  jobTitle: string;
}

export interface StaffMember extends RequestRecipient {
  username: string;
}

export type RequestStatus = 'sent' | 'in-progress' | 'completed' | 'approved' | 'rejected';

export const replacementMeals = ['Hamburger', 'Chicken & Rice', 'Grilled Cheese'] as const;
export type ReplacementMeal = typeof replacementMeals[number];

export interface MealReplacementInput {
  mealDate: string;
  meal: ReplacementMeal;
  notes?: string;
}

export interface VisitorRequestInput {
  visitorName: string;
  relation: string;
  over18: boolean;
}

export interface VisitationRequestInput {
  visitors: VisitorRequestInput[];
}

export type CareRequestInput = { recipientId: string; message: string } | MealReplacementInput | VisitorRequestInput | VisitationRequestInput;

type RequestDetails = { id: string; patientName: string; createdAt: string };

export type VisitorRequest = RequestDetails & VisitorRequestInput & {
  status: 'sent' | 'approved' | 'rejected';
  parentId: string;
  position: number;
};

export type VisitationRequest = RequestDetails & { visitors: VisitorRequest[] };

export type CareRequest = VisitorRequest | (RequestDetails & { status: RequestStatus } &
  ({ recipient: RequestRecipient; message: string } | Required<MealReplacementInput>));

export type CareRequestResponse = CareRequest | Omit<VisitorRequest, 'parentId' | 'position'> | VisitationRequest;

export interface PatientInput {
  name: string;
  medicationWindow: LocalWindow | null;
}

export interface NewPatientInput extends PatientInput {
  username?: string;
  password: string;
}

export function defaultPatientUsername(name: string) {
  const words = name.normalize('NFKC').toLowerCase().split(/\s+/u)
    .map((word) => word.replace(/[^\p{L}\p{N}\p{M}]/gu, '').replace(/^\p{M}+/u, ''))
    .filter(Boolean);
  const first = words[0] ?? 'patient';
  const lastInitial = words.length > 1 ? Array.from(words.at(-1)!)[0] : '';
  return first + lastInitial;
}

export type Patient = PatientInput & CatalogRecord & { username: string; version: number };

export interface IdempotentWrite {
  idempotencyKey: string;
}

export interface VersionedWrite extends IdempotentWrite {
  expectedVersion: number;
}

export interface RevisionConflict {
  statusCode: 409;
  message: string;
  currentVersion: number;
  currentPatientVersion?: number;
  code?: 'pinned-cancellation' | 'baseline-changed' | 'schedule-context-changed' | 'schedule-slot-elapsed' | 'schedule-incomplete'
    | 'event-superseded' | 'invalid-dose-transition' | 'administration-context-changed';
  receivingDays?: AdministrationDayRevision[];
}

export interface RegimenMedication {
  medicationId: string;
  rules: MedicationInput & { windowTimingOverride?: WindowTimingPreference };
  regimenStartAt: string | null;
}

export interface AssignedMeeting {
  meetingId: string;
  customEventId?: string;
  rules: MeetingInput;
}

export interface RegimenEdit {
  medicationId: string;
  /** Omission copies the catalog for a new assignment. Null removes the assignment. */
  value?: MedicationInput | null;
  /** Omission preserves an existing override. Null returns to the catalog setting. */
  windowTimingOverride?: WindowTimingPreference | null;
  /** A UTC instant for starting an interval regimen without a prior anchor. */
  regimenStartAt?: string | null;
}

export interface AssignmentEdit {
  meetingId: string;
  value?: MeetingInput | null;
}

export interface PatientRegimen {
  version: number;
  medications: RegimenMedication[];
}

export interface PatientMeetings {
  version: number;
  meetings: AssignedMeeting[];
}

export type DaySource = 'patient' | 'day';
export type EditScope = 'today' | 'future';
export type DayMedication = RegimenMedication & { id: string; source: DaySource };
export type DayMeeting = AssignedMeeting & { id: string; source: DaySource };

export type DoseStatus = 'pending' | 'delayed' | 'given' | 'missed' | 'refused' | 'cancelled';

export type AdministrationStatus = Exclude<DoseStatus, 'cancelled'>;

export type MyDayItem = {
  id: string;
  name: string;
} & (
  | { kind: 'meeting'; scheduledAt: string; durationMinutes: number }
  | { kind: 'medication'; scheduledAt: string | null; strengthForm: string; doseInstructions: string;
      status: DoseStatus; occurredAt: string | null; windowEndAt: string | null; ownerDate?: string }
);

export interface MyDay {
  dayId?: string;
  date: string;
  timezone: string;
  scheduleStatus: 'unavailable' | 'approved';
  /** Set when events are listed but planned dose times are withheld until staff review them. */
  unavailableReason?: 'staff-updating';
  items: MyDayItem[];
}

export type MyDayReminderTarget = {
  dayId: string; date: string; itemId: string; scheduledAt: string; meetingAssignmentId?: string;
};

export interface AdministrationDayRevision {
  date: string;
  version: number | null;
}

type AdministrationOutcome =
  | { status: 'given'; occurredAt: string; reason?: string | null }
  | { status: 'delayed' | 'missed' | 'refused'; occurredAt?: null; reason?: string | null };

type AdministrationWrite = VersionedWrite & {
  staffDisplayName?: string;
  /** Include each cross-date planned or affected actual day. Null version means the day does not exist. */
  expectedReceivingDays?: AdministrationDayRevision[];
  acknowledgeCancellation?: boolean;
  confirmPinnedCancellation?: boolean;
};

export type RecordAdministrationInput = AdministrationWrite & AdministrationOutcome;
export type CorrectAdministrationInput = AdministrationWrite & (
  | AdministrationOutcome
  | { status: 'pending'; occurredAt?: null; reason?: string | null }
);

export type AdministrationDiscrepancyRule = Extract<ScheduleIssue['ruleId'],
  'clinic-window' | 'medication-window' | 'fixed-time' | 'pinned-time' | 'meeting' | 'minimum-interval' |
  'maximum-interval' | 'pair-separation' | 'daily-maximum' | 'regimen-start' | 'carryover-medication'
> | 'planned-time';

export interface AdministrationDiscrepancy {
  ruleId: AdministrationDiscrepancyRule;
  message: string;
}

export interface AdministrationReasonRequired extends ValidationError {
  code: 'administration-reason-required';
  discrepancies: AdministrationDiscrepancy[];
}

export interface AdministrationEvent {
  id: string;
  obligationId: string;
  kind: 'recorded' | 'correction';
  status: AdministrationStatus;
  occurredAt: string | null;
  receivingDate: string | null;
  plannedAt: string | null;
  recordedAt: string;
  staffDisplayName: string;
  reason: string | null;
  supersedesEventId: string | null;
  discrepancies: AdministrationDiscrepancy[];
}

export interface AdministrationHistory {
  ownerDay: Pick<DayPlan, 'id' | 'patientId' | 'date' | 'timezone' | 'version'>;
  obligation: DoseObligation;
  latestEventId: string | null;
  effectiveEventId: string | null;
  receivingDays: AdministrationDayRevision[];
  events: AdministrationEvent[];
}

export type HandoffCorrection = Pick<AdministrationEvent, 'id' | 'obligationId' | 'status' | 'occurredAt' | 'recordedAt'> & {
  patientId: string;
  patientName: string;
  dayDate: string;
  medicationName: string | null;
  strengthForm: string | null;
  ordinal: number;
  previousStatus: AdministrationStatus;
  previousOccurredAt: string | null;
};

export interface AdministrationResult {
  event: AdministrationEvent;
  obligation: DoseObligation;
  ownerDayVersion: number;
  scheduleStatusBeforeRecord: DayPlan['scheduleStatus'];
}

export interface ReceivedAdministration extends ScheduleActualAdministration {
  ownerDayId: string;
  medication: RegimenMedication;
}

export interface DoseObligation {
  id: string;
  dayMedicationId: string;
  ordinal: number;
  medication: RegimenMedication;
  status: DoseStatus;
  originalScheduledAt: string | null;
  currentPlannedAt: string | null;
  pinnedAt: string | null;
  cancellationReason: string | null;
}

export type DayRefreshChange =
  | { kind: 'window'; before: LocalWindow; after: LocalWindow; source: 'patient' | 'clinic' }
  | { kind: 'medication'; before: RegimenMedication | null; after: RegimenMedication | null }
  | { kind: 'meeting'; before: AssignedMeeting | null; after: AssignedMeeting | null };

export interface DayPlan {
  id: string;
  patientId: string;
  patientVersion: number;
  date: string;
  timezone: string;
  version: number;
  medicationWindow: LocalWindow;
  windowSource: DaySource | 'clinic';
  medications: DayMedication[];
  meetings: DayMeeting[];
  obligations: DoseObligation[];
  /** Effective recorded times for Given obligations owned by this day. */
  givenAtByObligation?: Record<string, string>;
  scheduledCarryovers: { ownerDayId: string; obligation: DoseObligation }[];
  scheduleCarryForward: ScheduleCarryForward[];
  scheduleStatus: 'draft' | 'approved' | 'needs-review';
  /** Earliest instant requested for remaining slots on this day. */
  scheduleFrom: string | null;
  /** Effective cross-date given events on this clinic-local date. */
  receivedAdministrations: ReceivedAdministration[];
  needsRefresh: boolean;
  refreshReview: { token: string; changes: DayRefreshChange[] } | null;
}

export type DayEditResult = DayPlan & { scheduleTimingChanged: boolean };

export type DaySummaryObligation = Pick<DoseObligation, 'id' | 'ordinal' | 'status' | 'currentPlannedAt'> & {
  medication: { rules: Pick<RegimenMedication['rules'], 'name' | 'strengthForm'> };
};

export type DaySummary = Pick<DayPlan, 'date' | 'timezone' | 'scheduleStatus' | 'needsRefresh'> & {
  obligations: DaySummaryObligation[];
  scheduledCarryovers: { obligation: DaySummaryObligation }[];
  receivedAdministrations: Pick<ReceivedAdministration, 'obligationId'>[];
  /** Why the last attempt to schedule this version of the day failed. */
  scheduleCause?: string;
};

export type PatientDaySummary = { patientId: string } & (
  | { day: DaySummary }
  | { issue: 'No schedule yet' | 'Schedule unavailable' }
);

export type DayEdit =
  | ({ kind: 'medication'; scope?: EditScope; confirmPinnedCancellation?: boolean } & RegimenEdit)
  | ({ kind: 'meeting'; scope?: EditScope } & AssignmentEdit)
  | { kind: 'window'; scope?: EditScope; value: LocalWindow }
  | { kind: 'refresh'; baselineToken: string; confirmPinnedCancellation?: boolean };

/** Changes scoped to future dates must also match the ongoing patient revision. */
export type DayWrite = DayEdit & VersionedWrite & { expectedPatientVersion?: number };

/** The effective given event for an obligation. Corrections replace this view, not ledger history. */
export interface ScheduleActualAdministration {
  obligationId: string;
  eventId: string;
  occurredAt: string;
  /** Stable clinic-local administration date calculated in the owning day's timezone. */
  receivingDate?: string;
}

export interface ScheduleCarryForward {
  medicationId: string;
  sourceObligationId: string;
  anchorAt: string;
  earliestAt: string | null;
  deadlineAt: string | null;
}

export type ScheduleDay = Pick<DayPlan, 'id' | 'version' | 'date' | 'timezone' | 'medicationWindow' | 'medications' | 'meetings' | 'obligations'> &
  Partial<Pick<DayPlan, 'scheduleCarryForward' | 'scheduleFrom'>>;

export interface ScheduleInput {
  day: ScheduleDay;
  neighbors: ScheduleDay[];
  actualAdministrations: ScheduleActualAdministration[];
  blockedIntervals?: { id: string; startAt: string; endAt: string }[];
  remainingOnly?: boolean;
  /** Server-derived medication component for an automatic post-administration replan. */
  medicationIds?: string[];
  /** Server clock for live planning. Null is useful for evaluating a historical fixture. */
  now: string | null;
  /** Deterministic limit on candidate evaluations. The worker also enforces a wall-clock deadline. */
  searchLimit?: number;
}

export interface ScheduleIssue {
  ruleId: 'required-count' | 'daily-maximum' | 'clinic-window' | 'medication-window' | 'meeting'
    | 'fixed-time' | 'pinned-time' | 'past-slot' | 'minimum-interval' | 'maximum-interval'
    | 'pair-separation' | 'regimen-start' | 'past-anchor' | 'actual-time' | 'carryover-medication'
    | 'search-budget';
  message: string;
  medicationIds: string[];
  obligationIds: string[];
}

export interface ScheduleAssignment {
  obligationId: string;
  medicationId: string;
  ownerDayId: string;
  scheduledAt: string;
  previousAt: string | null;
  localTime: string;
  offset: string;
}

export interface ScheduleResult {
  status: 'optimal' | 'feasible' | 'infeasible' | 'context-required' | 'search-limit';
  inputVersion: number;
  optimalityProven: boolean;
  assignments: ScheduleAssignment[];
  unresolved: string[];
  conflicts: ScheduleIssue[];
  warnings?: ScheduleIssue[];
  discrepancies: ScheduleIssue[];
  carryForward: ScheduleCarryForward[];
  objective: { spreadSquaredMinutes: number; movementMinutes: number } | null;
}

export interface ScheduleOverrides {
  meeting?: { assignmentId: string; startTime: string };
  pin?: { obligationId: string; pinnedAt: string };
}

export type SchedulePreviewInput = VersionedWrite & {
  scheduleFrom?: string; remainingOnly?: boolean; administrationEventId?: string; overrides?: ScheduleOverrides;
};
export type ScheduleApplyInput = VersionedWrite & { proposalId: string };
export type SchedulePinInput = VersionedWrite & { pinnedAt: string | null };

export interface ScheduleProposal {
  id: string;
  dayId: string;
  createdAt: string;
  solverMs: number;
  result: ScheduleResult;
}
export const groupAttendanceStatuses = ['attended', 'missed', 'declined'] as const;
export type * from './group-attendance';
export type * from './patient-activity';
export type * from './events';

export function eventRevisionOn(revisions: readonly EventRevision[], date: string) {
  return revisions.reduce<EventRevision | undefined>((selected, revision) =>
    revision.effectiveDate <= date && (!selected || revision.version > selected.version) ? revision : selected, undefined);
}

export function eventOccurrenceOn(definition: EventDefinition | null | undefined, exception: EventException | undefined,
  date: string, weekday: number): EventOccurrence | null {
  if (!definition) return null;
  if (definition.schedule.kind !== 'once' && exception) return exception.occurrence;
  const { schedule, ...occurrence } = definition;
  const matches = schedule.kind === 'once' ? schedule.date === date : schedule.startDate <= date
    && (schedule.kind === 'monthly' ? schedule.startDate.slice(-2) === date.slice(-2)
      : schedule.weekdays.some((day) => day === weekday));
  return matches ? occurrence : null;
}
