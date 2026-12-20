import { z } from 'zod';
import { medicationInput, meetingInput } from '../catalog/catalog.validation';
import { idSchema, localWindow } from '../validation';

export const localDate = z.iso.date().refine((date) => date.slice(0, 4) !== '0000', 'Use a valid YYYY-MM-DD date.');
const utcInstant = z.iso.datetime({ offset: true }).transform((time) => new Date(time).toISOString());
const patientFields = { name: z.string().trim().min(1), medicationWindow: localWindow.nullable() };
const receipt = { idempotencyKey: z.string().trim().min(1).max(200) };
const versioned = { ...receipt, expectedVersion: z.int().positive() };
const regimenFields = {
  medicationId: idSchema,
  value: medicationInput.nullable().exactOptional(),
  windowTimingOverride: z.enum(['any', 'prefer-start']).nullable().exactOptional(),
  regimenStartAt: utcInstant.nullable().exactOptional(),
};
const assignmentFields = { meetingId: idSchema, value: meetingInput.nullable().exactOptional() };
const scope = {
  scope: z.enum(['today', 'future']).default('today'),
  expectedPatientVersion: z.int().positive().exactOptional(),
};
const pinned = { confirmPinnedCancellation: z.boolean().exactOptional() };

export const createInput = z.strictObject(receipt);
export const versionedInput = z.strictObject(versioned);
export const newPatientInput = z.strictObject({
  ...receipt, ...patientFields,
  username: z.string().trim().normalize('NFKC').toLowerCase().min(1)
    .regex(/^[\p{L}\p{N}][\p{L}\p{N}\p{M}._-]*$/u, 'Use letters, numbers, periods, underscores, or hyphens.').exactOptional(),
  // Existing patient-create receipts predate passwords and can still be replayed.
  password: z.string().min(1).max(1024).exactOptional(),
});
export const updatePatientInput = z.strictObject({ ...versioned, ...patientFields });
export const regimenInput = z.strictObject({ ...versioned, ...regimenFields });
export const assignmentInput = z.strictObject({ ...versioned, ...assignmentFields });
export const dayInput = z.discriminatedUnion('kind', [
  z.strictObject({ ...versioned, ...scope, ...pinned, ...regimenFields, kind: z.literal('medication') }),
  z.strictObject({ ...versioned, ...scope, ...assignmentFields, kind: z.literal('meeting') }),
  z.strictObject({ ...versioned, ...scope, kind: z.literal('window'), value: localWindow }),
  z.strictObject({ ...versioned, ...pinned, kind: z.literal('refresh'), baselineToken: z.hash('sha256') }),
]).superRefine((input, context) => {
  if ('scope' in input && input.scope === 'future' && input.expectedPatientVersion === undefined) {
    context.addIssue({ code: 'custom', path: ['expectedPatientVersion'], message: 'Include the current patient version for ongoing changes.' });
  }
});
