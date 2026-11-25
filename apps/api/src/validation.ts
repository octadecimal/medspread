import { BadRequestException } from '@nestjs/common';
import type { FieldError, ValidationError } from '@medspread/contracts';
import { z } from 'zod';

export function badFields(errors: FieldError[]): never {
  throw new BadRequestException({ statusCode: 400, errors } satisfies ValidationError);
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
export const localTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm in 24-hour time.');
export const localWindow = z.strictObject({ start: localTime, end: localTime }).refine(
  ({ start, end }) => start <= end,
  { path: ['end'], message: 'End must be at or after start.' },
);
