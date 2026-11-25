import { useHookstate, type Immutable } from '@hookstate/core';
import type { LocalWindow, Medication, MedicationInput, MedicationSeparation } from '@medspread/contracts';
import { useId, type ReactNode } from 'react';
import { Catalog } from './Catalog';

export function readMedication(form: FormData): MedicationInput {
  function optionalMinutes(name: string) {
    const value = form.get(name);
    return value === '' ? null : Number(value);
  }

  const windowEnds = form.getAll('windowEnd');
  const minimums = form.getAll('minimumMinutes');
  return {
    name: String(form.get('name')),
    strengthForm: String(form.get('strengthForm')),
    doseInstructions: String(form.get('doseInstructions')),
    requiredCount: Number(form.get('requiredCount')),
    dailyMaximum: Number(form.get('dailyMaximum')),
    minIntervalMinutes: optionalMinutes('minIntervalMinutes'),
    maxIntervalMinutes: optionalMinutes('maxIntervalMinutes'),
    allowedWindows: form.getAll('windowStart').map((start, index) => ({
      start: String(start), end: String(windowEnds[index]),
    })),
    fixedTimes: form.getAll('fixedTime').map(String),
    separations: form.getAll('separationTarget').map((medicationId, index) => ({
      medicationId: String(medicationId), minimumMinutes: Number(minimums[index]),
    })),
  };
}

function RuleRows<T>({ title, noun, initial, blank, children, canAdd = true }: {
  title: string;
  noun: string;
  initial: readonly T[];
  blank: T;
  children: (rule: Immutable<T>) => ReactNode;
  canAdd?: boolean;
}) {
  const rows = useHookstate(() => initial.map((value) => ({ key: crypto.randomUUID(), value })));
  return (
    <fieldset className="rule-group">
      <legend>{title}</legend>
      {rows.get().map(({ key, value }, index) => (
        <div className="rule-row" key={key}>
          {children(value)}
          <button type="button" aria-label={`Remove ${noun} ${index + 1}`} onClick={() => {
            rows.set((previous) => previous.filter((row) => row.key !== key));
          }}>Remove</button>
        </div>
      ))}
      <button type="button" disabled={!canAdd} onClick={() => {
        rows.set((previous) => [...previous, { key: crypto.randomUUID(), value: blank }]);
      }}>Add {noun}</button>
    </fieldset>
  );
}

export function DrugFields({ row, rows }: { row: Immutable<Medication> | undefined; rows: Immutable<Medication[]> }) {
  const dailyCountHelp = useId();
  const targets = rows.filter((target) => target.id !== row?.id && !target.archivedAt);
  return (
    <>
      <div className="fields">
        <label>Name<input name="name" defaultValue={row?.name} required /></label>
        <label>Strength and form<input name="strengthForm" defaultValue={row?.strengthForm} /></label>
        <label className="wide">Dose instructions<textarea name="doseInstructions" defaultValue={row?.doseInstructions} /></label>
        <div>
          <label>Required daily count<input name="requiredCount" type="number" min="0" defaultValue={row?.requiredCount}
            aria-describedby={dailyCountHelp} required /></label>
          <small className="muted" id={dailyCountHelp}>0 means no doses are scheduled unless overridden for a patient or day.</small>
        </div>
        <label>Daily maximum<input name="dailyMaximum" type="number" min="1" defaultValue={row?.dailyMaximum} required /></label>
        <label>Minimum interval (minutes)<input name="minIntervalMinutes" type="number" min="0" defaultValue={row?.minIntervalMinutes ?? ''} /></label>
        <label>Maximum interval (minutes)<input name="maxIntervalMinutes" type="number" min="0" defaultValue={row?.maxIntervalMinutes ?? ''} /></label>
      </div>
      <RuleRows<LocalWindow> title="Allowed windows" noun="window" initial={row?.allowedWindows ?? []} blank={{ start: '', end: '' }}>
        {(window) => (
          <>
            <label>Window start<input name="windowStart" type="time" defaultValue={window.start} required /></label>
            <label>Window end<input name="windowEnd" type="time" defaultValue={window.end} required /></label>
          </>
        )}
      </RuleRows>
      <RuleRows<string> title="Fixed times" noun="fixed time" initial={row?.fixedTimes ?? []} blank="">
        {(time) => <label>Fixed time<input name="fixedTime" type="time" step="1800" defaultValue={time} required /></label>}
      </RuleRows>
      <RuleRows<MedicationSeparation>
        title="Pairwise separation"
        noun="separation"
        initial={row?.separations ?? []}
        blank={{ medicationId: '', minimumMinutes: 0 }}
        canAdd={targets.length > 0}
      >
        {(pair) => {
          const archivedTarget = rows.find((target) => target.id === pair.medicationId && target.archivedAt);
          return (
            <>
              <label>
                Separate from
                <select name="separationTarget" defaultValue={pair.medicationId} required>
                  <option value="">Choose a medication</option>
                  {archivedTarget && <option value={archivedTarget.id}>{archivedTarget.name} (archived)</option>}
                  {targets.map((target) => <option key={target.id} value={target.id}>{[target.name, target.strengthForm].filter(Boolean).join(' · ')}</option>)}
                </select>
              </label>
              <label>Minimum separation (minutes)<input name="minimumMinutes" type="number" min="0" defaultValue={pair.medicationId ? pair.minimumMinutes : ''} required /></label>
            </>
          );
        }}
      </RuleRows>
      {targets.length === 0 && <p className="muted">Add another active medication to create a separation rule.</p>}
    </>
  );
}

export function Drugs() {
  return (
    <Catalog<Medication, MedicationInput>
      path="/medications"
      title="Drugs"
      noun="medication"
      readForm={readMedication}
      renderFields={(row, rows) => <DrugFields row={row} rows={rows} />}
      summarize={(row) => [row.strengthForm, `${row.requiredCount} required daily`, `${row.dailyMaximum} maximum`].filter(Boolean).join(' · ')}
    />
  );
}
