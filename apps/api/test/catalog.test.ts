import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MedicationInput } from '@medspread/contracts';
import { DataSource } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/main';
import { staffSession } from './staff-session';
import { ClinicSettingsEntity } from '../src/settings/clinic-settings.entity';

const defaultSettings = { timezone: 'America/Los_Angeles', medicationWindow: { start: '06:00', end: '22:00' } };
const settings = {
  timezone: 'America/Los_Angeles',
  medicationWindow: { start: '08:00', end: '19:00' },
};
const medication: MedicationInput = {
  name: 'Example A',
  strengthForm: 'Test form',
  doseInstructions: 'Fictional instructions',
  requiredCount: 2,
  dailyMaximum: 3,
  allowedWindows: [{ start: '08:00', end: '10:00' }, { start: '15:00', end: '19:00' }],
  fixedTimes: ['08:00', '19:00'],
  minIntervalMinutes: 30,
  maxIntervalMinutes: 720,
  separations: [],
};
const meeting = { name: 'Example meeting', startTime: '09:17', durationMinutes: 26 };

describe('catalog and clinic configuration', () => {
  let folder: string;
  let database: string;
  let app: Awaited<ReturnType<typeof createApp>> | undefined;

  async function open() {
    app = await createApp(database);
    await app.init();
    return staffSession(app);
  }

  beforeEach(async () => {
    vi.stubEnv('NODE_ENV', 'development');
    folder = await mkdtemp(join(tmpdir(), 'medspread-'));
    database = join(folder, 'catalog.sqlite');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await app?.close();
    app = undefined;
    await rm(folder, { recursive: true, force: true });
  });

  it('boots with empty catalogs and persists defaults for scheduling before clinic settings are saved', async () => {
    const api = await open();
    await api.get('/api/health').expect(200, { status: 'ok' });
    await api.get('/api/medications').expect(200, []);
    await api.get('/api/meetings').expect(200, []);

    const key = () => ({ idempotencyKey: randomUUID() });
    const date = '2099-01-02';
    const { body: patient } = await api.post('/api/patients')
      .send({ password: 'test', ...key(), name: 'Fictional patient', medicationWindow: null }).expect(201);
    const { body: added } = await api.post('/api/medications').send(medication).expect(201);
    const path = '/api/patients/' + patient.id;
    await api.put(path + '/regimen/' + date)
      .send({ ...key(), expectedVersion: patient.version, medicationId: added.id }).expect(200);
    const { body: day } = await api.post(path + '/days/' + date).send(key()).expect(201);
    expect(day).toMatchObject(defaultSettings);
    const { body: proposal } = await api.post('/api/days/' + day.id + '/schedule-preview')
      .send({ ...key(), expectedVersion: day.version }).expect(201);
    expect(proposal.result).toMatchObject({ status: 'optimal', assignments: [{ localTime: '08:00' }, { localTime: '19:00' }] });
    expect(await app!.get(DataSource).manager.find(ClinicSettingsEntity)).toEqual([
      { id: 1, timezone: 'America/Los_Angeles', windowStart: '06:00', windowEnd: '22:00' },
    ]);

    await app!.close();
    app = undefined;
    await (await open()).get('/api/clinic-settings').expect(200, defaultSettings);
  });

  it('creates, reads and updates catalog records and clinic settings across reopening', async () => {
    let api = await open();
    const created = await api.post('/api/medications').send(medication).expect(201);
    const addedMeeting = await api.post('/api/meetings').send(meeting).expect(201);
    const newMedication = { ...medication, name: 'Example A revised', fixedTimes: [], allowedWindows: [] };
    const newMeeting = { ...meeting, durationMinutes: 15 };
    const newSettings = { ...settings, timezone: 'Etc/UTC', medicationWindow: { start: '07:13', end: '16:54' } };
    const medicationPath = '/api/medications/' + created.body.id;
    const meetingPath = '/api/meetings/' + addedMeeting.body.id;

    expect(created.body).toEqual({ ...medication, windowTimingPreference: 'any', id: expect.any(String), archivedAt: null });
    await api.get(medicationPath).expect(200, created.body);
    await api.get(meetingPath).expect(200, addedMeeting.body);
    await api.put('/api/clinic-settings').send(settings).expect(200, settings);
    await api.put('/api/clinic-settings').send(newSettings).expect(200, newSettings);
    const savedMedication = await api.put(medicationPath).send(newMedication).expect(200);
    const savedMeeting = await api.put(meetingPath).send(newMeeting).expect(200);
    expect(savedMedication.body).toEqual({ ...newMedication, windowTimingPreference: 'any', id: created.body.id, archivedAt: null });
    expect(savedMeeting.body).toEqual({ ...newMeeting, id: addedMeeting.body.id, archivedAt: null });

    await app?.close();
    app = undefined;
    api = await open();
    await api.get('/api/clinic-settings').expect(200, newSettings);
    await api.get('/api/medications').expect(200, [savedMedication.body]);
    await api.get('/api/meetings').expect(200, [savedMeeting.body]);
    expect(await app!.get(DataSource).query('PRAGMA foreign_keys')).toEqual([{ foreign_keys: 1 }]);
  });

  it('guards timezone changes across both clinic dates while allowing aliases and preserving existing days', async () => {
    const api = await open();
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-27T01:00:00Z'));
    try {
      const key = () => ({ idempotencyKey: randomUUID() });
      const { body: patient } = await api.post('/api/patients')
        .send({ password: 'test', ...key(), name: 'Fictional patient', medicationWindow: null }).expect(201);
      const path = '/api/patients/' + patient.id;
      const dayPath = path + '/days/2026-11-26';
      // A staff change keeps a plan from being rebuilt in another zone.
      const useDay = async (on: string) => {
        await api.put(on).send({
          ...key(), expectedVersion: 1, kind: 'window', scope: 'today', value: { start: '08:00', end: '19:00' },
        }).expect(200);
        return (await api.get(on).expect(200)).body;
      };
      await api.post(dayPath).send(key()).expect(201);
      const day = await useDay(dayPath);
      const alias = { ...defaultSettings, timezone: 'US/Pacific' };
      const replacement = { ...defaultSettings, timezone: 'UTC' };
      await api.put('/api/clinic-settings').send(alias).expect(200, alias);
      await api.put('/api/clinic-settings').send(replacement).expect(409);
      await api.get('/api/clinic-settings').expect(200, alias);
      await api.get(dayPath).expect(200, day);

      now.mockReturnValue(Date.parse('2026-11-27T09:00:00Z'));
      await api.put('/api/clinic-settings').send(replacement).expect(200, replacement);
      await api.get(dayPath).expect(200, day);
      const nextDay = path + '/days/2026-11-27';
      await api.post(nextDay).send(key()).expect(201);
      await useDay(nextDay);
      now.mockReturnValue(Date.parse('2026-11-28T01:00:00Z'));
      await api.put('/api/clinic-settings').send(alias).expect(409);

      await api.post(path + '/archive').send({ ...key(), expectedVersion: patient.version }).expect(200);
      await api.put('/api/clinic-settings').send(alias).expect(200, alias);
    } finally {
      now.mockRestore();
    }
  });

  it.each([
    ['clinic-settings', defaultSettings, { ...defaultSettings, timezone: 'UTC' }, settings],
    ['medications', { ...medication, windowTimingPreference: 'any' },
      { ...medication, fixedTimes: ['08:00'] }, { ...medication, name: 'My edited name' }],
    ['meetings', meeting, { ...meeting, durationMinutes: 37 }, { ...meeting, name: 'My edited meeting' }],
  ] as const)('rejects stale %s edits and accepts a refreshed snapshot', async (route, original, otherEdit, myEdit) => {
    const api = await open();
    const collection = '/api/' + route;
    const path = route === 'clinic-settings' ? collection
      : collection + '/' + (await api.post(collection).send(original).expect(201)).body.id;
    const { body: changed } = await api.put(path).send(otherEdit).expect(200);
    await api.put(path).send({ ...myEdit, expected: original }).expect(409)
      .expect(({ body }) => expect(body.code).toBe('record-changed'));
    await api.get(path).expect(200, changed);
    const expected = route === 'medications' ? { ...otherEdit, windowTimingPreference: 'any' } : otherEdit;
    await api.put(path).send({ ...myEdit, expected }).expect(200)
      .expect(({ body }) => expect(body).toMatchObject(myEdit));
  });

  it('saves blank and omitted medication descriptions as empty strings across reopening', async () => {
    let api = await open();
    const created = await api.post('/api/medications').send({ ...medication, strengthForm: '', doseInstructions: '  ' }).expect(201);
    const path = '/api/medications/' + created.body.id;
    const descriptions = { strengthForm: '', doseInstructions: '' };
    expect(created.body).toMatchObject(descriptions);
    await api.get(path).expect(200, created.body);
    await api.put(path).send(medication).expect(200);
    const updated = await api.put(path).send({ ...medication, strengthForm: undefined, doseInstructions: undefined }).expect(200);
    expect(updated.body).toEqual(created.body);

    await app?.close();
    app = undefined;
    api = await open();
    await api.get(path).expect(200, updated.body);
  });

  it('creates and reads a medication with zero required daily doses', async () => {
    const api = await open();
    const input = { ...medication, requiredCount: 0, fixedTimes: [] };
    const saved = (await api.post('/api/medications').send(input).expect(201)).body;
    expect(saved).toMatchObject(input);
    await api.get('/api/medications/' + saved.id).expect(200, saved);
    await api.post('/api/medications').send({ ...input, fixedTimes: ['08:00'] }).expect(400)
      .expect(({ body }) => expect(body.errors).toContainEqual({ field: 'fixedTimes', message: expect.any(String) }));
  });

  it('archives meetings and keeps separation references readable after archiving and reopening', async () => {
    let api = await open();
    const target = (await api.post('/api/medications').send({ ...medication, name: 'Example B' }).expect(201)).body;
    const separations = [{ medicationId: target.id, minimumMinutes: 45 }];
    const source = (await api.post('/api/medications').send({ ...medication, separations }).expect(201)).body;
    const addedMeeting = (await api.post('/api/meetings').send(meeting).expect(201)).body;

    await api.delete('/api/medications/' + target.id).expect(204);
    await api.delete('/api/meetings/' + addedMeeting.id).expect(204);
    const archivedTarget = (await api.get('/api/medications/' + target.id).expect(200)).body;
    expect(archivedTarget.archivedAt).toEqual(expect.any(String));
    await api.delete('/api/medications/' + target.id).expect(204);
    await api.get('/api/medications/' + target.id).expect(200, archivedTarget);
    expect((await api.put('/api/meetings/' + addedMeeting.id).send(meeting).expect(409)).body.message)
      .toBe('Archived events cannot be edited.');
    await api.put('/api/medications/' + target.id).send(medication).expect(409);
    const revisedSource = (await api.put('/api/medications/' + source.id)
      .send({ ...medication, name: 'Example A revised', separations }).expect(200)).body;
    expect(revisedSource.separations).toEqual(separations);
    await api.post('/api/medications').send({ ...medication, separations }).expect(400);

    await app?.close();
    app = undefined;
    api = await open();
    await api.get('/api/medications/' + target.id).expect(200, archivedTarget);
    await api.get('/api/medications/' + source.id).expect(200, revisedSource);
    expect((await api.get('/api/meetings/' + addedMeeting.id).expect(200)).body.archivedAt).toEqual(expect.any(String));
  });

  it('rejects malformed rules, unknown fields and contradictory scalar bounds', async () => {
    const api = await open();
    const badInputs: [object, string][] = [
      [{ surprise: true }, 'surprise'],
      [{ strengthForm: 10 }, 'strengthForm'],
      [{ doseInstructions: null }, 'doseInstructions'],
      [{ windowTimingPreference: 'later' }, 'windowTimingPreference'],
      [{ allowedWindows: [{ start: '08:00', end: '10:00', extra: true }] }, 'allowedWindows.0.extra'],
      [{ requiredCount: -1 }, 'requiredCount'],
      [{ requiredCount: 0.5 }, 'requiredCount'],
      [{ requiredCount: null }, 'requiredCount'],
      [{ requiredCount: 4 }, 'requiredCount'],
      [{ dailyMaximum: 1.5 }, 'dailyMaximum'],
      [{ dailyMaximum: '4' }, 'dailyMaximum'],
      [{ minIntervalMinutes: -1 }, 'minIntervalMinutes'],
      [{ minIntervalMinutes: 800 }, 'minIntervalMinutes'],
      [{ fixedTimes: ['08:15'] }, 'fixedTimes.0'],
      [{ fixedTimes: ['24:00'] }, 'fixedTimes.0'],
      [{ fixedTimes: ['08:00', '08:00'] }, 'fixedTimes.1'],
      [{ fixedTimes: ['08:00', '09:00', '10:00'] }, 'fixedTimes'],
      [{ fixedTimes: ['12:00'] }, 'fixedTimes.0'],
      [{ allowedWindows: [{ start: '11:00', end: '09:00' }] }, 'allowedWindows.0.end'],
    ];
    for (const [patch, field] of badInputs) {
      const result = await api.post('/api/medications').send({ ...medication, ...patch }).expect(400);
      expect(result.body.errors).toContainEqual({ field, message: expect.any(String) });
    }
    const nonFinite = await api.post('/api/medications').set('Content-Type', 'application/json')
      .send(JSON.stringify(medication).replace('"dailyMaximum":3', '"dailyMaximum":1e999')).expect(400);
    expect(nonFinite.body.errors).toContainEqual({ field: 'dailyMaximum', message: expect.any(String) });
    await api.get('/api/medications').expect(200, []);

    // Catalog validation checks individual rules. Schedule feasibility is evaluated later.
    await api.post('/api/medications').send({ ...medication, maxIntervalMinutes: 30 }).expect(201);
  });

  it('validates both sides of separations and preserves existing data after a rejected update', async () => {
    const api = await open();
    const source = (await api.post('/api/medications').send(medication).expect(201)).body;
    const path = '/api/medications/' + source.id;
    const unknownId = '0ca6f353-bd2b-4763-a1aa-bb632f00ebd7';
    for (const medicationId of [source.id, unknownId, 'wrong shape']) {
      const result = await api.put(path).send({
        ...medication, separations: [{ medicationId, minimumMinutes: 5 }],
      }).expect(400);
      expect(result.body.errors).toContainEqual({ field: 'separations.0.medicationId', message: expect.any(String) });
    }

    const target = (await api.post('/api/medications').send({ ...medication, name: 'Example B' }).expect(201)).body;
    const pair = { medicationId: target.id, minimumMinutes: 12 };
    const duplicate = await api.put(path).send({ ...medication, separations: [pair, pair] }).expect(400);
    expect(duplicate.body.errors).toContainEqual({ field: 'separations.1.medicationId', message: expect.any(String) });
    await api.get(path).expect(200, source);

    await api.put('/api/medications/' + target.id).send({
      ...medication, separations: [{ medicationId: source.id, minimumMinutes: 25 }],
    }).expect(200);
    const saved = await api.put(path).send({ ...medication, separations: [pair] }).expect(200);
    expect(saved.body.separations).toEqual([pair]);
    await expect(app!.get(DataSource).query('DELETE FROM medication WHERE id = ?', [target.id]))
      .rejects.toThrow(/FOREIGN KEY constraint failed/i);
  });

  it('validates event weekdays and detects stale weekday changes', async () => {
    const api = await open();
    const input = { name: 'Group', startTime: '09:00', durationMinutes: 30 };
    for (const [weekdays, field] of [[[], 'weekdays'], [[2, 2], 'weekdays'], [[8], 'weekdays.0']]) {
      const { body } = await api.post('/api/meetings').send({ ...input, weekdays }).expect(400);
      expect(body.errors).toContainEqual({ field, message: expect.any(String) });
    }
    const { body: created } = await api.post('/api/meetings').send({ ...input, weekdays: [5, 1] }).expect(201);
    const path = '/api/meetings/' + created.id;
    await api.get(path).expect(200, { ...created, weekdays: [1, 5] });
    await api.put(path).send({ ...input, weekdays: [2], expected: { ...input, weekdays: [5, 1] } }).expect(200);
    await api.put(path).send({ ...input, expected: { ...input, weekdays: [1, 5] } }).expect(409);
    await api.put(path).send({ ...input, expected: { ...input, weekdays: [2] } }).expect(200);
    await api.get(path).expect(200, { id: created.id, archivedAt: null, ...input });
  });

  it('rejects malformed settings and meetings with field errors', async () => {
    const api = await open();
    for (const timezone of ['', 'Imaginary/City', '+05:00', 'PST']) {
      const result = await api.put('/api/clinic-settings').send({ ...settings, timezone }).expect(400);
      expect(result.body.errors).toContainEqual({ field: 'timezone', message: expect.any(String) });
    }
    const reversed = await api.put('/api/clinic-settings')
      .send({ ...settings, medicationWindow: { start: '10:00', end: '09:00' } }).expect(400);
    expect(reversed.body.errors).toContainEqual({ field: 'medicationWindow.end', message: expect.any(String) });
    const invalidMeeting = await api.post('/api/meetings').send({
      name: ' ', startTime: '9:00', durationMinutes: 0, unknown: true,
    }).expect(400);
    expect(invalidMeeting.body.errors.map((error: { field: string }) => error.field))
      .toEqual(expect.arrayContaining(['name', 'startTime', 'durationMinutes', 'unknown']));
    await api.get('/api/clinic-settings').expect(200, defaultSettings);
    await api.get('/api/meetings').expect(200, []);
    expect((await api.get('/api/meetings/0ca6f353-bd2b-4763-a1aa-bb632f00ebd7').expect(404)).body.message)
      .toBe('Event not found.');
  });
});
