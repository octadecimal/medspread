import type { AdministrationDiscrepancy, FieldError } from '@medspread/contracts';

export const sessionExpired = 'medspread:session-expired';

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly fields: FieldError[] = [], readonly code?: string, readonly discrepancies: AdministrationDiscrepancy[] = []) {
    super(message);
  }
}

export async function apiRequest<T>(path: string, options?: RequestInit, timeoutMs?: number): Promise<T> {
  const hasDeadline = path === '/auth/session' || path === '/auth/accounts' || path === '/auth/login'
    || path === '/me/requests' || path === '/me/request-recipients' || path === '/staff' || path.startsWith('/staff/requests');
  const budget = timeoutMs ?? (hasDeadline ? 10_000 : undefined);
  if (budget === undefined) return request<T>(path, options);

  const controller = new AbortController();
  const callerSignal = options?.signal;
  const cancel = () => controller.abort(callerSignal?.reason);
  if (callerSignal?.aborted) cancel();
  else callerSignal?.addEventListener('abort', cancel, { once: true });
  const deadline = setTimeout(() => controller.abort(), budget);
  try {
    return await request<T>(path, { ...options, signal: controller.signal });
  } catch (error) {
    if (!callerSignal?.aborted && (controller.signal.aborted || error instanceof TypeError)) {
      throw new ApiError(0, 'Could not reach Medspread. Check your connection and try again.');
    }
    throw error;
  } finally {
    clearTimeout(deadline);
    callerSignal?.removeEventListener('abort', cancel);
  }
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch('/api' + path, options);
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith('/auth/') && !options?.signal?.aborted) {
      window.dispatchEvent(new Event(sessionExpired));
    }
    const body = await response.json().catch(() => ({}));
    throw new ApiError(response.status, body.message ?? 'Request failed. Try again.', body.errors, body.code, body.discrepancies);
  }
  if (response.status === 204) return undefined as T;
  return response.json();
}

export function jsonRequest(method: 'POST' | 'PUT' | 'DELETE', body: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}
