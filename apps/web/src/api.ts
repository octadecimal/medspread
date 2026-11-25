import type { AdministrationDiscrepancy, FieldError } from '@medspread/contracts';

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly fields: FieldError[] = [], readonly code?: string, readonly discrepancies: AdministrationDiscrepancy[] = []) {
    super(message);
  }
}

export async function apiRequest<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch('/api' + path, options);
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new ApiError(response.status, body.message ?? 'Request failed. Try again.', body.errors, body.code, body.discrepancies);
  }
  if (response.status === 204) return undefined as T;
  return response.json();
}

export function jsonRequest(method: 'POST' | 'PUT', body: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}
