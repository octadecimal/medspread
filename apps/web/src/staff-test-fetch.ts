import { vi } from 'vitest';

export function stubSignedInFetch(request: typeof fetch) {
  vi.stubGlobal('fetch', ((input, init) => String(input) === '/api/auth/session'
    ? Promise.resolve(Response.json({ username: 'test.doctor', name: 'Test Doctor', role: 'staff', jobTitle: 'Doctor' }))
    : request(input, init)) satisfies typeof fetch);
}
