import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('patient sends a request on mobile and the named staff member completes it', async ({ page }) => {
  const signIn = async (username: string) => {
    await page.getByRole('combobox', { name: 'Account' }).selectOption(username);
    await page.getByRole('button', { name: 'Sign in' }).click();
  };
  const signOut = () => page.getByRole('button', { name: 'Sign out' }).click();
  await page.goto('/');
  await signIn('test.doctor');
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  const directory = page.getByRole('link', { name: 'Staff directory' });
  await expect(directory).toBeVisible();
  await directory.click();
  await page.getByLabel('Name', { exact: true }).fill('Avery Brooks');
  await page.getByRole('combobox', { name: 'Job title' }).selectOption('Nurse');
  await page.getByRole('button', { name: 'Add staff member' }).click();
  await expect(page.getByText('Avery Brooks', { exact: true })).toBeVisible();
  const response = await page.request.post('/api/patients', { data: {
    name: 'Request Example', medicationWindow: null, idempotencyKey: randomUUID(),
  } });
  expect(response.status()).toBe(201);
  const { username } = await response.json();
  await signOut();
  await page.setViewportSize({ width: 390, height: 670 });
  await signIn(username);
  await expect(page.getByRole('heading', { name: 'My Day' })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Patient navigation' });
  await expect(nav).toHaveCSS('position', 'fixed');
  const myDay = nav.getByRole('link', { name: 'My Day', exact: true });
  const requests = nav.getByRole('link', { name: 'Requests', exact: true });
  const settings = nav.getByRole('link', { name: 'Settings', exact: true });
  await expect(myDay).toHaveAttribute('aria-current', 'page');
  await expect(nav.getByRole('link').last()).toHaveAccessibleName('Settings');
  await expect(settings.locator('span')).toBeHidden();
  await expect(settings.locator('svg')).toBeVisible();
  for (const tab of [myDay, requests, settings]) {
    const target = (await tab.boundingBox())!;
    expect(target.width).toBeGreaterThanOrEqual(48);
    expect(target.height).toBeGreaterThanOrEqual(48);
  }
  await settings.click();
  await expect(page).toHaveURL('/settings');
  await expect(settings).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible();
  await page.setViewportSize({ width: 1000, height: 670 });
  await expect(nav).not.toHaveCSS('position', 'fixed');
  await expect(settings.locator('span')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 670 });
  for (const tab of [myDay, requests]) {
    await expect(tab.locator('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(await tab.evaluate((element) => {
      const icon = element.querySelector('svg')!.getBoundingClientRect();
      const label = element.querySelector('span')!.getBoundingClientRect();
      return icon.right < label.left && Math.abs((icon.top + icon.bottom) - (label.top + label.bottom)) < 2;
    })).toBe(true);
  }
  await requests.focus();
  await page.keyboard.press('Enter');
  await expect(requests).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText('No requests yet.')).toBeVisible();
  await page.getByRole('button', { name: 'Make a request' }).click();
  await expect(page.getByRole('heading', { name: 'Choose a staff member' })).toBeFocused();
  await page.getByRole('button', { name: 'Avery Brooks Nurse' }).click();
  await expect(page.getByRole('heading', { name: 'Write your message' })).toBeFocused();
  await page.getByRole('textbox', { name: 'Message' }).fill('Could we talk after lunch?');

  let sends = 0;
  let releaseFailedSend!: () => void;
  const failedSendGate = new Promise<void>((resolve) => { releaseFailedSend = resolve; });
  await page.route('**/api/me/requests', async (route) => {
    if (route.request().method() !== 'POST' || ++sends !== 1) return route.continue();
    await route.fetch();
    await failedSendGate;
    await route.abort();
  });
  await page.getByRole('button', { name: 'Send request' }).click();
  try {
    const sending = page.getByRole('button', { name: 'Sending…' });
    await expect(sending).toBeDisabled();
    await sending.locator('..').dispatchEvent('submit');
  } finally {
    releaseFailedSend();
  }
  await expect(page.getByRole('alert')).toContainText('Check your connection and try again.');
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('Could we talk after lunch?');
  await page.getByRole('button', { name: 'Send request' }).click();
  await expect(page.getByText('Request sent to Avery Brooks.', { exact: true })).toHaveRole('status');
  const history = page.getByRole('list', { name: 'Request history' });
  expect(sends).toBe(2);
  await expect(history.getByRole('listitem')).toHaveCount(1);
  await expect(history.getByText('Avery Brooks', { exact: true })).toBeVisible();
  await expect(history.getByText('Sent', { exact: true })).toBeVisible();

  await page.setViewportSize({ width: 320, height: 460 });
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  const lastHistoryItem = history.locator('time').last();
  await expect.poll(async () => {
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const item = await lastHistoryItem.boundingBox();
    const bar = await nav.boundingBox();
    return !!item && !!bar && item.y >= 0 && item.y + item.height <= bar.y;
  }).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  expect(await requests.locator('span').evaluate((label) =>
    label.getBoundingClientRect().height <= 2 * parseFloat(getComputedStyle(label).lineHeight) + 1)).toBe(true);
  await page.evaluate(() => { document.documentElement.style.removeProperty('font-size'); });
  await page.setViewportSize({ width: 390, height: 670 });

  const recipients = await page.request.get('/api/me/request-recipients');
  expect(recipients.ok()).toBe(true);
  const { id: recipientId } = (await recipients.json()).find(({ name }: { name: string }) => name === 'Avery Brooks');
  const newerIds = [];
  for (const message of ['First newer request', 'Second newer request', 'Third newer request']) {
    const created = await page.request.post('/api/me/requests', { data: { recipientId, message, idempotencyKey: randomUUID() } });
    expect(created.status()).toBe(201);
    newerIds.push((await created.json()).id);
  }
  await signOut();

  await signIn('avery.brooks');
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  for (const id of newerIds) {
    for (const status of ['in-progress', 'completed']) {
      const update = await page.request.put('/api/staff/requests/' + id, { data: { status } });
      expect(update.ok()).toBe(true);
    }
  }
  await page.getByRole('button', { name: 'Refresh requests' }).click();
  await expect(page.getByText('1 request waiting for review.')).toBeVisible();
  await expect(page.getByText('Could we talk after lunch?')).toBeVisible();
  await expect(page.getByText('Third newer request')).toHaveCount(0);
  await page.getByRole('link', { name: 'View all requests' }).click();
  await expect(page.getByRole('heading', { name: 'My requests' })).toBeVisible();
  const assigned = page.getByRole('list', { name: 'Assigned requests' });
  await expect(assigned.getByText('Completed', { exact: true })).toHaveCount(3);
  const original = assigned.getByRole('listitem').filter({ hasText: 'Could we talk after lunch?' });
  await expect(original.getByText('Request Example', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Mark in progress' }).click();
  await expect(original.getByText('In progress', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'medspread' }).click();
  await expect(page.getByText('0 requests waiting for review.')).toBeVisible();
  await expect(page.getByText('Could we talk after lunch?')).toBeVisible();
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Requests' }).click();
  await page.getByRole('button', { name: 'Mark completed' }).click();
  await expect(original.getByText('Completed', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'medspread' }).click();
  await expect(page.getByText('0 requests waiting for review.')).toBeVisible();
  await expect(page.getByText('No open requests.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'View all requests' })).toBeVisible();
  await signOut();
  await signIn(username);
  await expect(page.getByRole('heading', { name: 'My Day' })).toBeVisible();
  await requests.click();
  await expect(history.getByText('Completed', { exact: true })).toHaveCount(4);
});
