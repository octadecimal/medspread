export const notificationMarker = 'medspread-notification';

export function notificationTap(payload: unknown): Record<string, string> | undefined {
  if (!payload || typeof payload !== 'object') return;
  // Firebase attaches the original message to notifications that it shows in the background.
  const data = 'medspread' in payload ? payload.medspread
    : 'FCM_MSG' in payload && (payload.FCM_MSG as { data?: unknown } | undefined)?.data;
  if (!data || typeof data !== 'object' || !('route' in data)) return;
  const { route } = data;
  if (route === 'staff-requests' || route === 'patient-requests') return { route };
  if (route !== 'my-day') return;
  const tap: Record<string, string> = { route };
  for (const key of ['dayId', 'date', 'itemId', 'scheduledAt', 'meetingAssignmentId']) {
    const value = (data as Record<string, unknown>)[key];
    if (typeof value === 'string') tap[key] = value;
  }
  return tap;
}
