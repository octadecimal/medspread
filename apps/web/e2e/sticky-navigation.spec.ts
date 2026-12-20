import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { test } from './patient-fixtures';

for (const role of ['staff', 'patient'] as const) {
  test(`${role} header and navigation stay visible while scrolling`, async ({ page, trackPatient }) => {
    const login = async (username: string) => {
      await expect(await page.request.post('/api/auth/login', { data: { username, password: 'test' } })).toBeOK();
    };
    await login('test.doctor');
    try {
      if (role === 'patient') {
        const patient = await page.request.post('/api/patients', {
          data: { name: 'Sticky Navigation Example', password: 'test', medicationWindow: null, idempotencyKey: randomUUID() },
        });
        expect(patient.status()).toBe(201);
        const { id, username } = await patient.json();
        trackPatient(id);
        await login(username);
      }

      for (const width of [900, 320]) {
        await page.setViewportSize({ width, height: 320 });
        await page.goto(role === 'staff' && width === 320 ? '/staff/more' : '/settings');
        const navName = role === 'patient' ? 'Patient navigation' : width === 320 ? 'Staff navigation' : 'Main navigation';
        const nav = page.getByRole('navigation', { name: navName });
        const banner = page.getByRole('banner');
        const title = role === 'patient' ? 'Settings' : width === 320 ? 'More' : 'Clinic settings';
        const heading = page.getByRole('heading', { name: title, exact: true });
        await expect(nav).toBeVisible();
        await expect(heading).toBeVisible();
        await page.evaluate(async () => {
          await document.fonts.ready;
          window.scrollTo(0, 0);
        });
        const bannerTop = await banner.evaluate((element) => element.getBoundingClientRect().top);
        const link = nav.getByRole('link', { name: role === 'patient' ? 'My Day' : 'Today', exact: true });
        const linkTop = await link.evaluate((element) => element.getBoundingClientRect().top);
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
        expect(await banner.evaluate((element) => element.getBoundingClientRect().top)).toBe(bannerTop);
        expect(await link.evaluate((element) => element.getBoundingClientRect().top)).toBe(linkTop);

        await heading.evaluate((element) => element.scrollIntoView({ block: 'start' }));
        const topBar = width > 320 ? nav : banner;
        expect((await heading.boundingBox())!.y).toBeGreaterThanOrEqual(
          await topBar.evaluate((element) => element.getBoundingClientRect().bottom),
        );
        await link.click();
        await expect(link).toHaveAttribute('aria-current', 'page');
      }
    } finally {
      if (role === 'patient') await login('test.doctor');
    }
  });
}
