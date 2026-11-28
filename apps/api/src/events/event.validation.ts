import { z } from 'zod';
import type { CreateScheduledEvent, EditScheduledEvent, EventDefinition, EventOccurrence } from '@medspread/contracts';
import { meetingInput, weekdaysInput } from '../catalog/catalog.validation';
import { createInput, localDate, versionedInput } from '../patients/patient.validation';
import { idSchema } from '../validation';

const audience = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('clinic') }),
  z.strictObject({
    kind: z.literal('patients'),
    patientIds: z.array(idSchema).min(1, 'Choose at least one patient.')
      .refine((ids) => new Set(ids).size === ids.length, 'Choose each patient only once.')
      .transform((ids) => ids.toSorted()),
  }),
]);
const occurrence = meetingInput.omit({ weekdays: true }).extend({ audience }) satisfies z.ZodType<EventOccurrence>;
const definition = occurrence.extend({
  schedule: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('once'), date: localDate }),
    z.strictObject({ kind: z.literal('weekly'), startDate: localDate, weekdays: weekdaysInput }),
    z.strictObject({ kind: z.literal('monthly'), startDate: localDate }),
  ]),
}) satisfies z.ZodType<EventDefinition>;

export const createEventInput = createInput.extend({ definition }) satisfies z.ZodType<CreateScheduledEvent>;
export const editEventInput = z.discriminatedUnion('scope', [
  versionedInput.extend({ scope: z.literal('future'), date: localDate, definition: definition.nullable() }),
  versionedInput.extend({ scope: z.literal('occurrence'), date: localDate, occurrence: occurrence.nullable() }),
]) satisfies z.ZodType<EditScheduledEvent>;
