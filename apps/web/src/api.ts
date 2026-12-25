import type { AdministrationDiscrepancy, FieldError } from '@medspread/contracts';

export const sessionExpired = 'medspread:session-expired';
let sessionCheck: Promise<void> | undefined;
let sessionRevision = 0;
let sessionIdentity = 0;

export function holdSessionRequests() {
  let resume!: () => void;
  const pending = new Promise<void>((resolve) => { resume = resolve; });
  sessionCheck = pending;
  sessionRevision++;
  return (sameAccount: boolean) => {
    if (!sameAccount) sessionIdentity++;
    if (sessionCheck === pending) sessionCheck = undefined;
    resume();
  };
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly fields: FieldError[] = [], readonly code?: string, readonly discrepancies: AdministrationDiscrepancy[] = [],
    readonly currentVersion?: number) {
    super(message);
  }
}

export async function apiRequest<T>(path: string, options?: RequestInit, timeoutMs?: number): Promise<T> {
  if (path.startsWith('/auth/') && !path.startsWith('/auth/password')) return requestWithDeadline<T>(path, options, timeoutMs);
  const identity = sessionIdentity;
  const read = !options?.method || options.method === 'GET';
  const verifyIdentity = () => {
    options?.signal?.throwIfAborted();
    if (identity !== sessionIdentity) throw new DOMException('The session changed.', 'AbortError');
  };
  for (;;) {
    while (sessionCheck) await sessionCheck;
    verifyIdentity();
    const revision = sessionRevision;
    const result = await requestWithDeadline<T>(path, options, timeoutMs).then(
      (data) => ({ data } as const),
      (error: unknown) => ({ error } as const),
    );
    while (sessionCheck) await sessionCheck;
    verifyIdentity();
    // Reload reads that overlapped verification before showing them in the retained shell.
    if (read && revision !== sessionRevision) continue;
    if ('data' in result) return result.data;
    if (result.error instanceof ApiError && result.error.status === 401 && revision === sessionRevision) {
      window.dispatchEvent(new Event(sessionExpired));
    }
    throw result.error;
  }
}

async function requestWithDeadline<T>(path: string, options?: RequestInit, timeoutMs?: number): Promise<T> {
  const hasDeadline = path === '/auth/session' || path === '/auth/accounts' || path === '/auth/login'
    || path.startsWith('/auth/password') || path.startsWith('/me/requests') || path === '/me/request-recipients'
    || path === '/staff' || path.startsWith('/staff/requests');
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
    const body = await response.json().catch(() => ({}));
    throw new ApiError(response.status, body.message ?? 'Request failed. Try again.', body.errors, body.code, body.discrepancies, body.currentVersion);
  }
  if (response.status === 204) return undefined as T;
  return response.json();
}

export function jsonRequest(method: 'POST' | 'PUT' | 'DELETE', body: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}
