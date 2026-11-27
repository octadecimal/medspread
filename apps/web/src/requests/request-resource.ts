import type { CareRequest } from '@medspread/contracts';
import { useResource } from '../catalog/resource';
import { useEventRefresh } from '../event-refresh';

export function useRequests(path: '/me/requests' | '/staff/requests') {
  const requests = useResource<CareRequest[]>(path, []);
  useEventRefresh(path + '/events', requests.retry);
  return requests;
}
