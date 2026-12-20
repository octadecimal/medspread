import { randomUUID } from 'node:crypto';
import type { Patient } from '@medspread/contracts';
import { expect, type Locator } from '@playwright/test';
import { test } from './patient-fixtures';

function scrollAndInspectAnimations(heading: Locator, target: 'top' | 'bottom') {
  return heading.evaluate((element, target) => new Promise<{ duration: number; transform: unknown; opacity: unknown }[]>((resolve) => {
    window.addEventListener('scroll', () => {
      const animations = element.closest('header')?.getAnimations({ subtree: true }) ?? [];
      resolve(animations.flatMap(({ effect }) => {
        if (!(effect instanceof KeyframeEffect)) return [];
        const first = effect.getKeyframes()[0];
        return [{ duration: Number(effect.getTiming().duration), transform: first?.transform, opacity: first?.opacity }];
      }));
    }, { once: true });
    window.scrollTo(0, target === 'top' ? 0 : document.documentElement.scrollHeight);
  }), target);
}

const desktopBreakpoint = { width: 992, height: 480 };
for (const [viewport, name] of [
  [{ width: 1280, height: 480 }, 'Avery Morgan'],
  [desktopBreakpoint, 'Avery Morgan'],
  [desktopBreakpoint, 'Alexandria Montgomery-Sutherland'],
  [{ width: 390, height: 520 }, 'Avery Morgan'],
  [{ width: 320, height: 520 }, 'Avery Morgan'],
] as const) {
  test.describe('Patient context at ' + viewport.width + 'px for ' + name, () => {
    test.use({ viewport, hasTouch: viewport.width < 500 });

    test('keeps identity, section navigation and date controls at the top while reading', async ({ page, trackPatient }, testInfo) => {
      await expect(await page.request.post('/api/auth/login', { data: { username: 'test.doctor', password: 'test' } })).toBeOK();
      const weekStart = '2026-12-01';
      const response = await page.request.post('/api/patients', {
        data: { name, password: 'test', medicationWindow: { start: '09:00', end: '18:00' }, idempotencyKey: randomUUID() },
      });
      await expect(response).toBeOK();
      const { id, username }: Patient = await response.json();
      trackPatient(id);
      await page.goto('/patients/' + id + '/week?date=' + weekStart);
      const heading = page.getByRole('heading', { name, exact: true });
      const windowLabel = page.getByText(/Patient default window/);
      const tabs = page.getByRole('tablist', { name: 'Patient day sections' });
      const active = tabs.getByRole('tab', { name: 'Week' });
      const date = page.getByLabel('Patient day', { exact: true });
      const next = page.getByRole('button', { name: 'Next week' });
      const masthead = page.getByRole('banner');
      await expect(windowLabel).toBeVisible();
      await expect(active).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByRole('tabpanel')).toContainText('Dec 7');
      expect(await heading.evaluate(element => element.closest('header')!.getAnimations({ subtree: true }).length)).toBe(0);
      const expandedTitle = await heading.evaluate(element => getComputedStyle(element).fontSize);
      const expandedDateWidth = (await date.boundingBox())!.width;
      const documentHeight = await page.evaluate(() => document.documentElement.scrollHeight);
      expect(await scrollAndInspectAnimations(heading, 'bottom')).toEqual(expect.arrayContaining([
        expect.objectContaining({ duration: 320, transform: 'scale(1.28)' }),
        expect.objectContaining({ duration: 320, transform: 'translateX(12px)', opacity: '0.45' }),
      ]));
      await expect.poll(async () => (await heading.boundingBox())!.y).toBeGreaterThanOrEqual((await masthead.boundingBox())!.height - 1);
      expect(await heading.evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeLessThan(parseFloat(expandedTitle));
      await expect(windowLabel).toHaveCSS('clip', 'rect(0px, 0px, 0px, 0px)');
      const accessibilityTree = await page.getByRole('main').ariaSnapshot();
      expect(accessibilityTree).toContain('Patient default window');
      expect(accessibilityTree).toContain('Username ' + username);
      if (name === 'Avery Morgan') {
        expect(await heading.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThan(3);
      }
      await expect(active).toBeInViewport({ ratio: 1 });
      await expect(date).toBeInViewport({ ratio: 1 });
      await expect(next).toBeInViewport({ ratio: 1 });
      const today = page.getByRole('button', { name: 'Today', exact: true });
      const dateBox = (await date.boundingBox())!;
      const todayBox = (await today.boundingBox())!;
      const dateCenter = dateBox.y + dateBox.height / 2;
      const todayCenter = todayBox.y + todayBox.height / 2;
      expect(Math.abs(dateCenter - todayCenter)).toBeLessThan(2);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
      expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(documentHeight);
      if (viewport.width >= 992) {
        expect(dateBox.width).toBeGreaterThanOrEqual(expandedDateWidth - 1);
        const positions = await heading.evaluate(async (element) => {
          const header = element.closest('header')!;
          await Promise.all(header.getAnimations({ subtree: true }).map(animation => animation.finished));
          return { nameRight: element.getBoundingClientRect().right, headerBottom: header.getBoundingClientRect().bottom };
        });
        const tabStrip = (await tabs.boundingBox())!;
        expect(tabStrip.x - positions.nameRight).toBeGreaterThanOrEqual(16);
        expect(tabStrip.x - positions.nameRight).toBeLessThanOrEqual(28);
        const lastTab = tabs.getByRole('tab', { name: 'Activity' });
        await expect(lastTab).toBeInViewport({ ratio: 1 });
        expect(Math.abs(tabStrip.y + tabStrip.height - positions.headerBottom)).toBeLessThan(1);
      }
      await page.screenshot({ path: testInfo.outputPath('compact.png'), animations: 'disabled' });

      expect(await scrollAndInspectAnimations(heading, 'top')).toEqual(expect.arrayContaining([
        expect.objectContaining({ duration: 320, transform: 'scale(0.8)' }),
        expect.objectContaining({ duration: 320, transform: 'translateX(-12px)', opacity: '0.45' }),
      ]));
      await expect(windowLabel).toBeVisible();
      await expect(heading).toHaveCSS('font-size', expandedTitle);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      expect(await scrollAndInspectAnimations(heading, 'bottom')).toEqual([]);
      await expect(windowLabel).toHaveCSS('clip', 'rect(0px, 0px, 0px, 0px)');
      expect(await scrollAndInspectAnimations(heading, 'top')).toEqual([]);
      await expect(heading).toHaveCSS('font-size', expandedTitle);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      const entry = page.getByRole('button', { name: /Saturday, December 5/ });
      await entry.evaluate(element => element.scrollIntoView({ block: 'start' }));
      await expect(windowLabel).toHaveCSS('clip', 'rect(0px, 0px, 0px, 0px)');
      const tabBox = (await tabs.boundingBox())!;
      expect((await entry.boundingBox())!.y).toBeGreaterThanOrEqual(tabBox.y + tabBox.height);
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await next.click();
      await expect(date).toHaveValue('2026-12-08');
      await expect(page.getByRole('tabpanel')).toContainText('Dec 14');
      expect(await heading.evaluate(element => element.closest('header')!.getAnimations({ subtree: true }).length)).toBe(0);
      await expect.poll(async () => {
        const currentTabs = (await tabs.boundingBox())!;
        const panel = (await page.getByRole('tabpanel').boundingBox())!;
        return panel.y - (currentTabs.y + currentTabs.height);
      }).toBeGreaterThanOrEqual(0);
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await active.press('ArrowRight');
      await expect(tabs.getByRole('tab', { name: 'Activity' })).toBeFocused();
      await expect(page).toHaveURL(/\/activity\?date=2026-12-08$/);
      await expect(date).toHaveCount(0);
      await expect(page.getByRole('heading', { name: 'Patient activity', exact: true })).toBeInViewport();
    });
  });
}
