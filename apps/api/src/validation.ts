import { isDeepStrictEqual } from 'node:util';
import { BadRequestException, ConflictException } from '@nestjs/common';
import type { FieldError, ValidationError } from '@medspread/contracts';
import { z } from 'zod';

export function badFields(errors: FieldError[]): never {
  throw new BadRequestException({ statusCode: 400, errors } satisfies ValidationError);
}

export function checkUnchanged(current: unknown, expected: unknown) {
  if (expected !== undefined && !isDeepStrictEqual(current, expected)) {
    throw new ConflictException({ code: 'record-changed', message: 'This record has changed. Reload and review the latest values.' });
  }
}

export function parseBody<T>(schema: z.ZodType<T>, value: unknown, field = 'body'): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    badFields(result.error.issues.flatMap((issue) => {
      const path = issue.path.map(String);
      if (issue.code === 'unrecognized_keys') {
        return issue.keys.map((key) => ({
          field: [...path, key].join('.'),
          message: 'Unknown field.',
        }));
      }
      return [{ field: path.join('.') || field, message: issue.message }];
    }));
  }
  return result.data;
}

export const idSchema = z.uuid().toLowerCase();
export const deviceTokenSchema = z.string().min(1).max(4096).regex(/^\S+$/);
export const exactInstant = z.iso.datetime({ offset: true })
  .refine((time) => /T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(time)
    && Number.isFinite(Date.parse(time)), 'Use an exact timestamp with seconds, up to three fractional digits, and an offset.')
  .transform((time) => new Date(time).toISOString());
export const localTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm in 24-hour time.');
export const localWindow = z.strictObject({ start: localTime, end: localTime }).refine(
  ({ start, end }) => start <= end,
  { path: ['end'], message: 'End must be at or after start.' },
);
