import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { devices, expect, test } from '@playwright/test';

test('open patient history, staff dashboard and staff list update across sessions', async ({ page, browser, baseURL }) => {
  assert(baseURL);
  const patient = await browser.newPage({ baseURL });
  const staff = await browser.newContext({ baseURL });
  try {
    const login = async (view: typeof page, username: string) => {
      const result = await view.request.post('/api/auth/login', { data: { username, password: 'test' } });
      expect(result.status()).toBe(200);
    };
    await login(page, 'test.doctor');
    const create = async (path: string, data: Record<string, unknown>) => {
      const result = await page.request.post(path, { data: { ...data, idempotencyKey: randomUUID() } });
      expect(result.status()).toBe(201);
      return result.json();
    };
    const person = await create('/api/patients', { password: 'test', name: 'Live Requests Patient', medicationWindow: null });
    const recipient = await create('/api/staff', { name: 'Live Requests Nurse', jobTitle: 'Nurse' });
    const dashboard = await staff.newPage();
    const inbox = await staff.newPage();
    await login(patient, person.username);
    await login(dashboard, recipient.username);
    await Promise.all([patient.goto('/requests'), dashboard.goto('/'), inbox.goto('/staff/requests')]);
    await expect(patient.getByText('No requests yet.')).toBeVisible();
    await expect(dashboard.getByText('0 requests waiting for review.')).toBeVisible();
    const messages = inbox.getByRole('tab', { name: 'Messages' });
    const meals = inbox.getByRole('tab', { name: 'Meal replacements' });
    await expect(inbox.getByRole('tab')).toHaveText(['Messages', 'Meal replacements', 'Visitors']);
    await expect(messages).toHaveAttribute('aria-selected', 'true');
    await messages.focus();
    await messages.press('ArrowRight');
    await expect(meals).toBeFocused();
    await expect(meals).toHaveAttribute('aria-selected', 'true');
    await expect(inbox.getByRole('tabpanel', { name: 'Meal replacements' })).toBeVisible();
    await meals.press('Home');
    await expect(messages).toBeFocused();
    await expect(messages).toHaveAttribute('aria-selected', 'true');
    await expect(inbox.getByText('No open requests addressed to you yet.')).toBeVisible();
    const compose = async (message: string) => {
      const tile = patient.getByRole('button', { name: 'Message staff' });
      await tile.click();
      await expect(tile).toHaveAttribute('aria-pressed', 'true');
      await expect(patient.getByRole('button', { name: 'Meal replacement' })).toBeDisabled();
      await patient.getByRole('combobox', { name: 'Staff member' }).selectOption({ label: 'Live Requests Nurse (Nurse)' });
      await patient.getByRole('textbox', { name: 'Message' }).fill(message);
    };
    const message = 'A request for the live inbox with a deliberately long unbroken detail: ' + 'followup'.repeat(24);
    await compose(message);
    await patient.getByRole('button', { name: 'Send request' }).click();
    await expect(dashboard.getByText('1 request waiting for review.')).toBeVisible();
    await expect(dashboard.getByText(message)).toBeVisible();
    await expect(inbox.getByText(message)).toBeVisible();
    const inboxRow = inbox.getByRole('list', { name: 'Assigned requests' }).getByRole('listitem').filter({ hasText: message });
    await expect(inboxRow).toHaveCSS('border-radius', '8px');
    await expect(inboxRow.getByText(message)).toHaveCSS('font-size', /^14\.22\d*px$/);
    await inbox.setViewportSize({ width: 320, height: 670 });
    expect(await inbox.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await inbox.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/staff/requests?tab=messages');
    await expect(page.getByRole('tab', { name: 'Messages' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tabpanel', { name: 'Messages' }).getByText('No open requests addressed to you yet.')).toBeVisible();
    await page.getByRole('tab', { name: 'Meal replacements' }).click();

    await compose('An unsent follow-up');
    const history = patient.getByRole('list', { name: 'Request history' });
    await inbox.getByRole('button', { name: 'Mark in progress' }).click();
    await expect(history.getByText('In progress', { exact: true })).toBeVisible();
    await expect(dashboard.getByText('0 requests waiting for review.')).toBeVisible();
    await expect(dashboard.getByText(message)).toBeVisible();

    const streamUrl = '**/api/me/requests/events';
    let releaseReconnect!: () => void;
    const reconnectGate = new Promise<void>((resolve) => { releaseReconnect = resolve; });
    await patient.route(streamUrl, async (route) => {
      await reconnectGate;
      await route.continue();
    });
    try {
      const reconnect = patient.waitForRequest(streamUrl);
      // Signing in as the same patient replaces the session and closes the old stream.
      await login(patient, person.username);
      await reconnect;
      await inbox.getByRole('button', { name: 'Mark completed' }).click();
      await expect(dashboard.getByText('No open requests.')).toBeVisible();
      await expect(history.getByText('In progress', { exact: true })).toBeVisible();
    } finally {
      releaseReconnect();
    }
    await expect(history.getByText('Completed', { exact: true })).toBeVisible();
    await expect(patient.getByRole('textbox', { name: 'Message' })).toHaveValue('An unsent follow-up');

    await patient.getByRole('button', { name: 'Cancel' }).click();
    await expect(patient.getByRole('button', { name: 'Message staff' })).toBeFocused();
    await patient.getByRole('button', { name: 'Meal replacement' }).click();
    await expect(patient.getByRole('heading', { name: 'Meal replacement' })).toBeFocused();
    const date = patient.getByLabel('Meal date');
    const defaults = await patient.request.get('/api/me/requests/meal-defaults');
    await expect(date).toHaveValue((await defaults.json()).mealDate);
    await date.fill('2026-12-02');
    const choice = patient.getByRole('combobox', { name: 'Meal', exact: true });
    await expect(choice.getByRole('option')).toHaveText(['Choose a meal', 'Hamburger', 'Chicken & Rice', 'Grilled Cheese']);
    await choice.selectOption('Chicken & Rice');
    await patient.getByRole('textbox', { name: 'Notes (optional)' }).fill('Pack separately');
    await patient.getByRole('button', { name: 'Send request' }).click();
    await expect(patient.getByText('Meal replacement request sent.')).toHaveRole('status');
    await meals.click();
    for (const view of [page, inbox]) {
      const row = view.getByRole('list', { name: 'Meal replacement requests' }).getByRole('listitem')
        .filter({ hasText: 'Live Requests Patient' });
      await expect(row).toContainText('Chicken & Rice');
      await expect(row).toContainText('Pack separately');
      await expect(row.getByText('Chicken & Rice')).toHaveCSS('font-size', /^16\.88\d*px$/);
      await expect(row.locator('time[datetime="2026-12-02"]')).toBeVisible();
      await expect(row).toHaveCSS('padding-bottom', '16px');
      await expect(row).toHaveCSS('border-bottom-width', '1px');
    }
    const prep = inbox.getByRole('region', { name: 'Meal prep' });
    await prep.getByText('1 × Chicken & Rice', { exact: true }).click();
    await expect(prep.getByText('Live Requests Patient')).toBeVisible();
    await expect(prep.getByText('Pack separately')).toBeVisible();
    await expect(dashboard.getByText('No open requests.')).toBeVisible();
    await page.getByRole('button', { name: 'Mark in progress' }).click();
    await expect(inbox.getByText('In progress', { exact: true })).toBeVisible();
    await inbox.getByRole('button', { name: 'Mark completed' }).click();
    await expect(prep.getByText('No open meal replacement requests.')).toBeVisible();
    await expect(history.getByText('Completed', { exact: true })).toHaveCount(2);
  } finally {
    await patient.close();
    await staff.close();
  }
});

const mobileTest = test.extend(devices['Pixel 7']);

mobileTest('patient sends a request on mobile and the named staff member completes it', async ({ page, browser, baseURL }) => {
  assert(baseURL);
  const signIn = async (username: string, password?: string) => {
    await page.getByRole('combobox', { name: 'Account' }).selectOption(username);
    if (password) await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
  };
  const signOut = () => page.getByRole('button', { name: 'Sign out' }).click();
  const staffNav = page.getByRole('navigation', { name: 'Staff navigation' });
  const staffMore = staffNav.getByRole('link', { name: 'More' });
  await page.goto('/');
  await signIn('test.doctor');
  await staffMore.click();
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  const directory = page.getByRole('link', { name: 'Staff directory' });
  await expect(directory).toBeVisible();
  await directory.click();
  await page.getByLabel('Name', { exact: true }).fill('Avery Brooks');
  await page.getByRole('combobox', { name: 'Job title' }).selectOption('Nurse');
  await page.getByRole('button', { name: 'Add staff member' }).click();
  await expect(page.getByText('Avery Brooks', { exact: true })).toBeVisible();
  const response = await page.request.post('/api/patients', { data: {
    name: 'Request Example', password: 'test', medicationWindow: null, idempotencyKey: randomUUID(),
  } });
  expect(response.status()).toBe(201);
  const { username } = await response.json();
  await staffMore.click();
  await signOut();
  await page.setViewportSize({ width: 390, height: 670 });
  await signIn(username, 'test');
  await expect(page.getByRole('heading', { name: 'My Day' })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Patient navigation' });
  await expect(nav).toHaveCSS('position', 'fixed');
  const myDay = nav.getByRole('link', { name: 'My Day', exact: true });
  const requests = nav.getByRole('link', { name: 'Requests', exact: true });
  const settings = nav.getByRole('link', { name: 'Settings', exact: true });
  await expect(myDay).toHaveAttribute('aria-current', 'page');
  await expect(nav.getByRole('link').last()).toHaveAccessibleName('Settings');
  await expect(settings.locator('span')).toBeVisible();
  await expect(settings.locator('svg')).toBeVisible();
  for (const tab of [myDay, requests, settings]) {
    const target = (await tab.boundingBox())!;
    expect(target.width).toBeGreaterThanOrEqual(48);
    expect(target.height).toBeGreaterThanOrEqual(48);
  }
  await settings.click();
  await expect(page).toHaveURL('/settings');
  await expect(settings).toHaveAttribute('aria-current', 'page');
  const medication = page.getByRole('region', { name: 'Medication Reminders' });
  const groups = page.getByRole('region', { name: 'Group Reminders' });
  const doses = medication.getByRole('checkbox', { name: 'Scheduled doses' });
  const closing = medication.getByRole('checkbox', { name: 'Window closing' });
  const upcoming = groups.getByRole('checkbox', { name: 'Upcoming groups' });
  for (const checkbox of [doses, closing, upcoming]) {
    await expect(checkbox).toBeVisible();
    await expect(checkbox).toBeChecked();
    await expect(checkbox).toHaveCSS('width', '18px');
    await expect(checkbox).toHaveCSS('height', '18px');
    expect((await checkbox.locator('..').boundingBox())!.height).toBeGreaterThanOrEqual(48);
  }
  await expect(doses).toHaveAccessibleDescription('10 minutes before and at the scheduled time');
  await expect(closing).toHaveAccessibleDescription('15 minutes before the window closes');
  await expect(upcoming).toHaveAccessibleDescription('10 minutes before group starts');
  await groups.getByText('10 minutes before group starts').click();
  await expect(upcoming).not.toBeChecked();
  await expect(doses).toBeChecked();
  await expect(closing).toBeChecked();
  const landscape = devices['Pixel 7 landscape'].viewport;
  await page.setViewportSize(landscape);
  await expect(nav).toHaveCSS('position', 'fixed');
  await expect(settings.locator('span')).toBeVisible();
  expect(await nav.evaluate((bar) => bar.getBoundingClientRect().bottom)).toBe(landscape.height);
  await page.setViewportSize({ width: 390, height: 670 });

  const desktop = await browser.newPage({ ...devices['Desktop Chrome'], baseURL });
  try {
    await expect(await desktop.request.post('/api/auth/login', { data: { username, password: 'test' } })).toBeOK();
    await desktop.goto('/settings');
    const desktopNav = desktop.getByRole('navigation', { name: 'Patient navigation' });
    const settingsLabel = desktopNav.getByRole('link', { name: 'Settings', exact: true }).locator('span');
    await expect(desktopNav).toHaveCSS('position', 'static');
    await expect(settingsLabel).toBeVisible();
    await desktop.setViewportSize({ width: 390, height: 670 });
    await expect(desktopNav).toHaveCSS('position', 'fixed');
    await expect(settingsLabel).toBeVisible();
  } finally {
    await desktop.close();
  }
  for (const tab of [myDay, requests, settings]) {
    await expect(tab.locator('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(await tab.evaluate((element) => {
      const icon = element.querySelector('svg')!.getBoundingClientRect();
      const label = element.querySelector('span')!.getBoundingClientRect();
      return icon.bottom < label.top && Math.abs((icon.left + icon.right) - (label.left + label.right)) < 2;
    })).toBe(true);
  }
  await requests.focus();
  await page.keyboard.press('Enter');
  await expect(requests).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText('No requests yet.')).toBeVisible();
  await page.getByRole('button', { name: 'Message staff' }).click();
  await expect(page.getByRole('heading', { name: 'Message staff' })).toBeFocused();
  await page.getByRole('combobox', { name: 'Staff member' }).selectOption({ label: 'Avery Brooks (Nurse)' });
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
  await expect(page.getByRole('heading', { name: 'Requests' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Messages' })).toHaveAttribute('aria-selected', 'true');
  const assigned = page.getByRole('list', { name: 'Assigned requests' });
  const show = page.getByRole('combobox', { name: 'Show' });
  await expect(show).toHaveValue('open');
  await expect(assigned.getByText('Completed', { exact: true })).toHaveCount(0);
  await show.selectOption('completed');
  await expect(assigned.getByText('Completed', { exact: true })).toHaveCount(3);
  for (const row of await assigned.getByRole('listitem').all()) {
    await expect(row).toHaveCSS('padding-bottom', '16px');
    await expect(row).toHaveCSS('border-bottom-width', '1px');
  }
  await show.selectOption('open');
  const original = assigned.getByRole('listitem').filter({ hasText: 'Could we talk after lunch?' });
  await expect(original.getByText('Request Example', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Mark in progress' }).click();
  await expect(original.getByText('In progress', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'medspread' }).click();
  await expect(page.getByText('0 requests waiting for review.')).toBeVisible();
  await expect(page.getByText('Could we talk after lunch?')).toBeVisible();
  await staffNav.getByRole('link', { name: 'Requests' }).click();
  await expect(page.getByRole('tab', { name: 'Messages' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'Mark completed' }).click();
  await expect(original).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'Request marked completed.' })).toBeVisible();
  await page.getByRole('button', { name: 'View completed' }).click();
  await expect(original.getByText('Completed', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'medspread' }).click();
  await expect(page.getByText('0 requests waiting for review.')).toBeVisible();
  await expect(page.getByText('No open requests.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'View all requests' })).toBeVisible();
  await staffMore.click();
  await signOut();
  await signIn(username, 'test');
  await expect(page.getByRole('heading', { name: 'My Day' })).toBeVisible();
  await requests.click();
  await expect(history.getByText('Completed', { exact: true })).toHaveCount(4);
});

test('patient submits a batch and staff decides separately for each visitor', async ({ page, browser, baseURL }) => {
  assert(baseURL);
  const patient = await browser.newPage({ baseURL, viewport: { width: 390, height: 670 } });
  try {
    await expect(await page.request.post('/api/auth/login', {
      data: { username: 'test.doctor', password: 'test' },
    })).toBeOK();
    const created = await page.request.post('/api/patients', {
      data: { name: 'Visitation Example', password: 'test', medicationWindow: null, idempotencyKey: randomUUID() },
    });
    expect(created.status()).toBe(201);
    const { id, username } = await created.json();
    await expect(await patient.request.post('/api/auth/login', { data: { username, password: 'test' } })).toBeOK();
    await Promise.all([patient.goto('/requests'), page.goto('/staff/requests')]);

    const messages = page.getByRole('tab', { name: 'Messages' });
    const visitors = page.getByRole('tab', { name: 'Visitors' });
    await messages.press('End');
    await expect(visitors).toBeFocused();
    await expect(visitors).toHaveAttribute('aria-selected', 'true');
    await expect(page).toHaveURL('/staff/requests?tab=visitors');

    const open = patient.getByRole('button', { name: 'Visitation request' });
    const send = patient.getByRole('button', { name: 'Send request' });
    const add = patient.getByRole('button', { name: 'Add visitor' });
    const name = patient.getByRole('textbox', { name: 'Name', exact: true });
    const relation = patient.getByRole('textbox', { name: 'Relation', exact: true });
    const over18 = patient.getByRole('checkbox', { name: 'Over 18' });
    const draft = patient.getByRole('list', { name: 'Visitors to send' });
    await open.click();
    await expect(patient.getByRole('heading', { name: 'Visitation request' })).toBeFocused();
    await expect(send).toBeDisabled();
    await expect(over18).not.toBeChecked();
    await name.fill('Robin Rivera');
    await expect(add).toBeDisabled();
    await relation.fill('Friend');
    await add.click();
    await expect(name).toBeFocused();
    await expect(name).toHaveValue('');
    await expect(draft.getByText('Robin Rivera')).toBeVisible();
    await expect(send).toBeEnabled();

    await name.fill('Unfinished visitor');
    await expect(send).toBeDisabled();
    await patient.getByRole('button', { name: 'Clear visitor fields' }).click();
    await expect(send).toBeEnabled();

    await name.fill('Remove Me');
    await relation.fill('Friend');
    await add.click();
    await draft.getByRole('button', { name: 'Remove Remove Me' }).click();
    await expect(draft.getByRole('listitem')).toHaveCount(1);

    await name.fill('Jamie Rivera');
    await relation.fill('Sibling');
    await over18.check();
    await add.click();
    await expect(over18).not.toBeChecked();
    await expect(draft.getByRole('listitem')).toHaveCount(2);
    await expect(page.getByText('No visitation requests yet.')).toBeVisible();

    const attempts: { visitors: unknown[]; idempotencyKey: string }[] = [];
    await patient.route('**/api/me/requests', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      attempts.push(route.request().postDataJSON());
      if (attempts.length !== 1) return route.continue();
      await route.fetch();
      await route.abort();
    });
    await send.click();
    await expect(patient.getByRole('alert')).toContainText('Check your connection and try again.');
    await expect(draft.getByRole('listitem')).toHaveCount(2);
    await send.click();
    await expect(patient.getByText('Visitation request sent.')).toHaveRole('status');
    await expect(open).toBeFocused();
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toEqual(attempts[1]);
    expect(attempts[0]?.visitors).toEqual([
      { visitorName: 'Robin Rivera', relation: 'Friend', over18: false },
      { visitorName: 'Jamie Rivera', relation: 'Sibling', over18: true },
    ]);

    const inbox = page.getByRole('list', { name: 'Visitation requests' });
    const card = inbox.locator(':scope > li');
    await expect(card).toHaveCount(1);
    const people = card.getByRole('list', { name: 'Visitors' });
    const robin = people.getByRole('listitem').filter({ hasText: 'Robin Rivera' });
    const jamie = people.getByRole('listitem').filter({ hasText: 'Jamie Rivera' });
    await expect(robin).toContainText('Over 18 · No');
    await expect(jamie).toContainText('Over 18 · Yes');
    await expect(robin).toContainText('Pending approval');
    await expect(robin.getByRole('button', { name: 'Approve Robin Rivera' })).toBeEnabled();
    await robin.getByRole('button', { name: 'Reject Robin Rivera' }).click();
    await expect(page.getByText('Visitor rejected.')).toHaveRole('status');
    await expect(robin).toBeFocused();
    await expect(robin.getByText('Rejected', { exact: true })).toBeVisible();
    await expect(robin.getByRole('button')).toHaveCount(0);
    await expect(jamie.getByText('Pending approval', { exact: true })).toBeVisible();

    const history = patient.getByRole('list', { name: 'Request history' });
    await expect(history.locator(':scope > li')).toHaveCount(1);
    await expect(history.getByText('0 approved · 1 rejected · 1 pending')).toBeVisible();
    const historyVisitors = history.getByRole('list', { name: 'Visitors' });
    await expect(historyVisitors.getByRole('listitem').filter({ hasText: 'Robin Rivera' }).getByText('Rejected', { exact: true })).toBeVisible();
    await expect(historyVisitors.getByRole('listitem').filter({ hasText: 'Jamie Rivera' })).toContainText('Pending approval');
    const childAnchor = await robin.getAttribute('id');
    await page.goto('/staff/handoff');
    const openRequests = page.getByRole('region', { name: 'Open requests' });
    await expect(openRequests.getByText(/Jamie Rivera/)).toBeVisible();
    await expect(openRequests.getByText(/Robin Rivera/)).toHaveCount(0);
    await openRequests.getByRole('link', { name: 'Visitation requests' }).click();
    await jamie.getByRole('button', { name: 'Approve Jamie Rivera' }).click();
    await expect(page.getByText('Visitor approved.')).toHaveRole('status');
    await expect(jamie).toBeFocused();
    await expect(jamie.getByText('Approved', { exact: true })).toBeVisible();
    await expect(jamie.getByRole('button')).toHaveCount(0);
    await expect(history.getByText('1 approved · 1 rejected')).toBeVisible();
    await page.goto('/staff/handoff');
    await expect(openRequests.getByText('No open requests.')).toBeVisible();
    await page.goto('/patients/' + id + '/activity');
    const activity = page.getByRole('list', { name: 'Activity entries' }).locator(':scope > li')
      .filter({ has: page.getByRole('heading', { name: 'Visitation requested' }) });
    await expect(activity).toHaveCount(1);
    await expect(activity).toContainText('1 approved · 1 rejected');
    await expect(activity.getByText('Rejected', { exact: true })).toBeVisible();
    await expect(activity).toContainText('Jamie Rivera');
    await activity.getByRole('link', { name: 'Open request' }).click();
    await expect(visitors).toHaveAttribute('aria-selected', 'true');
    await expect(card).toBeFocused();
    await page.goto('/staff/requests?tab=visitors#' + childAnchor);
    await expect(robin).toBeFocused();
  } finally {
    await patient.close();
  }
});
