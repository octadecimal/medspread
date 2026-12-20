import { z } from 'zod';
import type { MedicationInput, MeetingInput } from '@medspread/contracts';
import { idSchema, localTime, localWindow } from '../validation';

const text = z.string().trim().min(1);
const description = z.string().trim().default('');
const fixedTime = localTime.refine(
  (time) => time.endsWith(':00') || time.endsWith(':30'),
  'Use a half-hour time.',
);

export const medicationInput = z.strictObject({
  name: text,
  strengthForm: description,
  doseInstructions: description,
  requiredCount: z.int().nonnegative(),
  dailyMaximum: z.int().positive(),
  allowedWindows: z.array(localWindow),
  windowTimingPreference: z.enum(['any', 'prefer-start']).exactOptional(),
  fixedTimes: z.array(fixedTime),
  minIntervalMinutes: z.int().nonnegative().nullable(),
  maxIntervalMinutes: z.int().nonnegative().nullable(),
  separations: z.array(z.strictObject({ medicationId: idSchema, minimumMinutes: z.int().nonnegative() })),
}).superRefine((medication, context) => {
  const { requiredCount, dailyMaximum, minIntervalMinutes, maxIntervalMinutes, fixedTimes, allowedWindows } = medication;
  if (requiredCount > dailyMaximum) {
    context.addIssue({ code: 'custom', path: ['requiredCount'], message: 'Required count cannot exceed the daily maximum.' });
  }
  if (minIntervalMinutes !== null && maxIntervalMinutes !== null && minIntervalMinutes > maxIntervalMinutes) {
    context.addIssue({ code: 'custom', path: ['minIntervalMinutes'], message: 'Minimum cannot exceed maximum.' });
  }
  if (fixedTimes.length > requiredCount) {
    context.addIssue({ code: 'custom', path: ['fixedTimes'], message: 'Fixed times cannot exceed the required count.' });
  }

  const usedTimes = new Set<string>();
  fixedTimes.forEach((time, index) => {
    if (usedTimes.has(time)) {
      context.addIssue({ code: 'custom', path: ['fixedTimes', index], message: 'Fixed times must be unique.' });
    }
    usedTimes.add(time);
    if (allowedWindows.length > 0 && !allowedWindows.some(({ start, end }) => start <= time && time <= end)) {
      context.addIssue({ code: 'custom', path: ['fixedTimes', index], message: 'Fixed time must be inside an allowed window.' });
    }
  });

  const usedTargets = new Set<string>();
  medication.separations.forEach(({ medicationId }, index) => {
    if (usedTargets.has(medicationId)) {
      context.addIssue({
        code: 'custom',
        path: ['separations', index, 'medicationId'],
        message: 'Use one separation rule per target medication.',
      });
    }
    usedTargets.add(medicationId);
  });
}) satisfies z.ZodType<MedicationInput>;

export const weekdaysInput = z.array(z.literal([1, 2, 3, 4, 5, 6, 7])).min(1, 'Choose at least one day.')
  .refine((days) => new Set(days).size === days.length, 'Choose each weekday only once.')
  .transform((days) => days.toSorted((a, b) => a - b));

export const meetingInput = z.strictObject({
  name: text,
  startTime: localTime,
  durationMinutes: z.int().positive(),
  weekdays: weekdaysInput.exactOptional(),
}) satisfies z.ZodType<MeetingInput>;
