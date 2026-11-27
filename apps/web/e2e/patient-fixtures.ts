import { randomUUID } from 'node:crypto';
import type { Patient } from '@medspread/contracts';
import { expect, test as base } from '@playwright/test';

export const test = base.extend<{ trackPatient: (id: string) => void }>({
  trackPatient: async ({ page }, use) => {
    const patientIds = new Set<string>();
    await use((id) => patientIds.add(id));
    // Tests share the API database. Archive only the patients this test created.
    for (const id of patientIds) {
      const path = '/api/patients/' + id;
      const response = await page.request.get(path);
      await expect(response).toBeOK();
      const { version, archivedAt }: Patient = await response.json();
      if (archivedAt) continue;
      const archived = await page.request.post(path + '/archive', {
        data: { expectedVersion: version, idempotencyKey: randomUUID() },
      });
      await expect(archived).toBeOK();
    }
  },
});
