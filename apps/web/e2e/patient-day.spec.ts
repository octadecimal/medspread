import { expect, test } from '@playwright/test';

function utcDate(offset: number) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

test('plans a patient day, records and corrects outcomes, and inherits ongoing settings', async ({ page }, testInfo) => {
  const activeDay = utcDate(-1);
  const followingDay = utcDate(0);
  const actualDay = utcDate(-2);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const tab = (name: string) => page.getByRole('tab', { name, exact: true });
  const checklist = page.getByRole('region', { name: 'Dose checklist' });
  const timeline = page.getByRole('region', { name: 'Daily timeline' });
  const dose = (ordinal: number) => checklist.getByRole('listitem', { name: 'Training medication · Dose ' + ordinal });
  const dialog = page.getByRole('dialog');

  await page.goto('/');
  await button('Settings').click();
  await page.getByLabel('IANA timezone').fill('UTC');
  await page.getByLabel('Medication window start').fill('08:00');
  await page.getByLabel('Medication window end').fill('18:00');
  await button('Save clinic settings').click();
  await expect(page.getByText('Settings saved.')).toBeVisible();

  await button('Drugs').click();
  await button('Add medication').click();
  await page.getByLabel('Name', { exact: true }).fill('Training medication');
  await page.getByLabel('Required daily count').fill('4');
  await page.getByLabel('Daily maximum').fill('4');
  await page.getByLabel('Minimum interval (minutes)').fill('120');
  await page.getByLabel('Maximum interval (minutes)').fill('240');
  await button('Save medication').click();
  await expect(page.getByText('Training medication', { exact: true })).toBeVisible();
  await expect(page.getByText('4 required daily · 4 maximum', { exact: true })).toBeVisible();

  await button('Meetings').click();
  await button('Add meeting').click();
  await page.getByLabel('Name', { exact: true }).fill('Care team check-in');
  await page.getByLabel('Start time').fill('12:10');
  await page.getByLabel('Duration (minutes)').fill('50');
  await button('Save meeting').click();
  await expect(page.getByText('Care team check-in', { exact: true })).toBeVisible();

  await button('Patients').click();
  await button('Add patient').click();
  await page.getByLabel('Patient name').fill('Taylor Example');
  await button('Save patient').click();
  await page.getByLabel('Patient day', { exact: true }).fill(activeDay);
  await expect(page.getByText('No plan exists for this date.')).toBeVisible();
  const creatingDay = page.waitForResponse((response) => response.request().method() === 'POST'
    && response.url().endsWith('/days/' + activeDay));
  await button('Create patient day').click();
  const createdDay = await creatingDay;
  expect(createdDay.status()).toBe(201);
  await expect(page.getByText('No schedule generated')).toBeVisible();
  await expect(page.getByText('Patient day not found.')).toHaveCount(0);
  await expect(button('Generate schedule')).toBeEnabled();
  const readDay = await page.request.get(createdDay.url());
  expect(readDay.status()).toBe(200);
  expect(await readDay.json()).toMatchObject({ id: (await createdDay.json()).id, date: activeDay });

  await tab('Medications').click();
  await button('Add medication').click();
  await page.getByLabel('Catalog medication').selectOption({ label: 'Training medication' });
  await expect(page.getByLabel(/Regimen start/)).toHaveCount(0);
  await expect(page.getByRole('radio', { name: 'Today only' })).toBeChecked();
  await page.getByRole('radio', { name: 'Also use for future days' }).check();
  await button('Save medication').click();
  await expect(page.getByText('4 required daily', { exact: true })).toBeVisible();
  await button('Edit Training medication').click();
  const medications = page.getByRole('tabpanel', { name: 'Medications' });
  await medications.getByLabel('Dose instructions').fill('Draft instructions');
  await tab('Meetings').click();
  await expect(button('Edit Training medication')).toHaveCount(0);
  await button('Assign meeting').click();
  const meetings = page.getByRole('tabpanel', { name: 'Meetings' });
  await meetings.getByLabel('Catalog meeting').selectOption({ label: 'Care team check-in' });
  await tab('Medications').click();
  await expect(medications.getByLabel('Dose instructions')).toHaveValue('Draft instructions');
  await medications.getByRole('button', { name: 'Cancel' }).click();
  await tab('Meetings').click();
  await expect(meetings.getByLabel('Start time')).toHaveValue('12:10');
  await page.getByRole('radio', { name: 'Also use for future days' }).check();
  await button('Save meeting').click();
  await tab('Schedule').click();
  await expect(checklist.getByRole('listitem')).toHaveCount(4);
  await expect(timeline.getByText('12:10 · Care team check-in')).toBeVisible();
  await tab('Settings').click();
  await expect(button('Edit patient defaults')).toBeVisible();
  await button('Edit daily window').click();
  await page.getByLabel('Medication window start').fill('08:30');
  await button('Save window').click();
  await expect(page.getByText('08:30–18:00 · UTC')).toBeVisible();
  await tab('Schedule').click();

  await dose(1).getByRole('button', { name: 'Pin slot' }).click();
  await dialog.getByLabel('Pinned clinic time').fill('09:00');
  await dialog.getByRole('button', { name: 'Save pin' }).click();
  await expect(dose(1).getByText('Pinned ' + activeDay + ' 09:00 +00:00')).toBeVisible();
  await dose(1).getByRole('button', { name: 'Edit pin' }).click();
  await dialog.getByRole('button', { name: 'Unpin' }).click();
  await expect(dose(1).getByText('Pinned ', { exact: false })).toHaveCount(0);

  await button('Generate schedule').click();
  await expect(page.getByText('Schedule ready')).toBeVisible();
  await expect(timeline.getByText(/^Planned \d{2}:\d{2}$/)).toHaveCount(4);
  await expect(button('Apply schedule')).toHaveCount(0);

  await dose(1).getByRole('button', { name: 'Given', exact: true }).click();
  await expect(dialog.getByLabel('Given at')).toHaveValue(new RegExp('^' + utcDate(0)));
  await dialog.getByLabel('Given at').fill(actualDay + 'T08:12:37');
  await expect(dialog.getByLabel('Staff display name')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Save outcome' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(timeline.getByText('Actual ' + actualDay + ' 08:12:37 +00:00')).toBeVisible();

  for (const [ordinal, outcome] of [[2, 'Delayed'], [3, 'Missed'], [4, 'Refused']] as const) {
    await dose(ordinal).getByRole('button', { name: outcome, exact: true }).click();
    await dialog.getByRole('button', { name: 'Save outcome' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(dose(ordinal).getByText(outcome, { exact: true })).toBeVisible();
  }

  await dose(1).getByRole('button', { name: 'Correct' }).click();
  await dialog.getByLabel('Given at').fill(actualDay + 'T08:13:49');
  await dialog.getByRole('button', { name: 'Save correction' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(timeline.getByText('Actual ' + actualDay + ' 08:13:49 +00:00')).toBeVisible();

  await page.setViewportSize({ width: 1280, height: 900 });
  expect((await checklist.boundingBox())!.x).toBeGreaterThan((await timeline.boundingBox())!.x);
  await page.screenshot({ path: testInfo.outputPath('daily-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect((await checklist.boundingBox())!.y).toBeGreaterThan((await timeline.boundingBox())!.y);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.screenshot({ path: testInfo.outputPath('daily-mobile.png'), fullPage: true });

  await page.getByLabel('Patient day', { exact: true }).fill(followingDay);
  await button('Create patient day').click();
  await expect(timeline.getByText('12:10 · Care team check-in')).toBeVisible();
  await expect(checklist.getByRole('listitem')).toHaveCount(4);
  await tab('Settings').click();
  await expect(page.getByText('08:00–18:00 · UTC')).toBeVisible();

  await page.getByLabel('Patient day', { exact: true }).fill(activeDay);
  await expect(tab('Settings')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText(/^08:30/)).toBeVisible();
  await tab('Schedule').click();
  await dose(1).getByRole('button', { name: 'View record' }).click();
  await expect(dialog.getByText('Actual ' + actualDay + ' 08:12:37 +00:00')).toBeVisible();
  await expect(dialog.getByText('Actual ' + actualDay + ' 08:13:49 +00:00')).toBeVisible();
  await expect(dialog.getByText(/Correction/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dose(1).getByRole('button', { name: 'View record' })).toBeFocused();
});
