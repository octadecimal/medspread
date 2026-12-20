import { useHookstate, type Immutable } from '@hookstate/core';
import { EditorInput, EditorTimeField, fieldMessages, useFieldFeedback } from './EditorInput';
import type { FieldError, LocalWindow, Medication, MedicationInput, MedicationSeparation, WindowTimingPreference } from '@medspread/contracts';
import { memo, useEffect, useId, useLayoutEffect, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Breadcrumb } from '../Breadcrumb';
import { formatTime, formatWindow } from '../time';
import { Catalog, type CatalogEditorProps } from './Catalog';

export function readMedication(form: FormData): MedicationInput {
  function optionalMinutes(name: string) {
    const value = form.get(name);
    return value === '' ? null : Number(value);
  }

  const windowEnds = form.getAll('windowEnd');
  const minimums = form.getAll('minimumMinutes');
  const windowTimingPreference = form.get('windowTimingPreference');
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
    ...(windowTimingPreference === 'any' || windowTimingPreference === 'prefer-start' ? { windowTimingPreference } : {}),
    fixedTimes: form.getAll('fixedTime').map(String),
    separations: form.getAll('separationTarget').map((medicationId, index) => ({
      medicationId: String(medicationId), minimumMinutes: Number(minimums[index]),
    })),
  };
}

type RuleMessages = (field?: string) => readonly string[];

function RuleRows<T>({ title, noun, initial, blank, children, errors, path, canAdd = true }: {
  title: string;
  noun: string;
  initial: readonly T[];
  blank: T;
  children: (rule: Immutable<T>, messages: RuleMessages) => ReactNode;
  errors: readonly FieldError[] | undefined;
  path: string;
  canAdd?: boolean;
}) {
  const rows = useHookstate(() => initial.map((value) => ({ key: crypto.randomUUID(), value })));
  const current = rows.get();
  const [validation, setValidation] = useState<{ errors: readonly FieldError[]; indexes: ReadonlyMap<string, number> }>();
  // Server paths use submitted positions. Keep those positions attached to the draft row keys for this response.
  if (validation?.errors !== errors) {
    setValidation(errors && { errors, indexes: new Map(current.map(({ key }, index) => [key, index])) });
  }
  const { description, content } = useFieldFeedback(fieldMessages(errors, path));
  return (
    <fieldset className="rule-group" aria-describedby={description}>
      <legend>{title}</legend>
      {content}
      {current.map(({ key, value }, index) => {
        const validatedIndex = validation?.indexes.get(key);
        const messages: RuleMessages = (field) => validatedIndex === undefined
          ? [] : fieldMessages(errors, [path, validatedIndex, field].filter((part) => part !== undefined).join('.'));
        return <div className="rule-row" key={key}>
          {children(value, messages)}
          <button type="button" aria-label={`Remove ${noun} ${index + 1}`} onClick={() => {
            rows.set((previous) => previous.filter((row) => row.key !== key));
          }}>Remove</button>
        </div>;
      })}
      <button type="button" disabled={!canAdd} onClick={() => {
        rows.set((previous) => [...previous, { key: crypto.randomUUID(), value: blank }]);
      }}>Add {noun}</button>
    </fieldset>
  );
}

const tabFields = {
  Basics: ['name', 'requiredCount', 'dailyMaximum'],
  Details: ['strengthForm', 'doseInstructions'],
  Timing: ['minIntervalMinutes', 'maxIntervalMinutes', 'allowedWindows', 'windowTimingPreference', 'windowTimingOverride', 'fixedTimes'],
  Separation: ['separations'],
} as const;
type MedicationTab = keyof typeof tabFields;
const tabs = Object.keys(tabFields) as MedicationTab[];

interface MedicationRuleFieldsProps {
  row: Immutable<Medication> | undefined;
  rows: Immutable<Medication[]>;
  errors: readonly FieldError[] | undefined;
  windowTimingOverride?: WindowTimingPreference | undefined;
}

const windowTimingLabels = {
  'prefer-start': 'Prefer start of window',
  any: 'Any time in window',
};

export function patientWindowTimingLabel(override: WindowTimingPreference | undefined, clinicMedication?: Pick<Medication, 'windowTimingPreference'>) {
  if (override) return windowTimingLabels[override] + ' for this patient';
  return clinicMedication
    ? 'Follow clinic default (' + windowTimingLabels[clinicMedication.windowTimingPreference ?? 'any'].toLowerCase() + ')'
    : 'Follow clinic default';
}

export function MedicationRuleFields({ timingReview, ...props }: MedicationRuleFieldsProps & { timingReview: object | undefined }) {
  const [active, setActive] = useState<MedicationTab>(timingReview ? 'Timing' : 'Basics');
  useLayoutEffect(() => { if (timingReview) setActive('Timing'); }, [timingReview]);
  return <MedicationFields {...props} active={active} setActive={setActive} />;
}

const SeparationFields = memo(function SeparationFields({ row, rows, errors }: Pick<MedicationRuleFieldsProps, 'row' | 'rows' | 'errors'>) {
  const targets = rows.filter((target) => target.id !== row?.id && !target.archivedAt);
  const archivedTargets = new Map(rows.filter((target) => target.archivedAt).map((target) => [target.id, target]));
  const options = targets.map((target) => <option key={target.id} value={target.id}>{[target.name, target.strengthForm].filter(Boolean).join(' · ')}</option>);
  return <>
    <RuleRows<MedicationSeparation>
      title="Pairwise separation"
      noun="separation"
      initial={row?.separations ?? []}
      blank={{ medicationId: '', minimumMinutes: 0 }}
      canAdd={targets.length > 0}
      path="separations" errors={errors}
    >
      {(pair, messages) => {
        const archivedTarget = archivedTargets.get(pair.medicationId);
        return <SeparationRule pair={pair} targetName={archivedTarget?.name} options={options} messages={messages} />;
      }}
    </RuleRows>
    {targets.length === 0 && <p className="muted">Add another active medication to create a separation rule.</p>}
  </>;
});

function SeparationRule({ pair, targetName, options, messages }: {
  pair: Readonly<MedicationSeparation>; targetName: string | undefined; options: ReactNode; messages: RuleMessages;
}) {
  const id = useId();
  const { description, content } = useFieldFeedback(messages('medicationId'));
  return <>
    <div className="separation-target">
      <label htmlFor={id}>Separate from</label>
      <select id={id} name="separationTarget" defaultValue={pair.medicationId} required aria-describedby={description}
        aria-invalid={description ? true : undefined}>
        <option value="">Choose a medication</option>
        {targetName && <option value={pair.medicationId}>{targetName} (archived)</option>}
        {options}
      </select>
      {content}
    </div>
    <EditorInput label="Minimum separation (minutes)" name="minimumMinutes" type="number" min="0"
      defaultValue={pair.medicationId ? pair.minimumMinutes : ''} required messages={messages('minimumMinutes')} />
  </>;
}

function MedicationFields({ row, rows, errors, windowTimingOverride, active, setActive, catalog }: MedicationRuleFieldsProps & {
  active: MedicationTab;
  setActive: (tab: MedicationTab) => void;
  catalog?: boolean;
}) {
  const id = useId();
  const tabId = (tab: MedicationTab) => id + '-tab-' + tab;
  const panelId = (tab: MedicationTab) => id + '-panel-' + tab;
  const dailyCountHelp = id + '-daily-count-help';
  const timingHelp = id + '-timing-help';
  const clinicMedication = rows.find((medication) => medication.id === row?.id);

  useEffect(() => {
    for (const { field } of errors ?? []) {
      const name = field.replace(/^value\./, '').split('.')[0];
      const tab = tabs.find((section) => tabFields[section].some((key) => key === name));
      if (tab) {
        setActive(tab);
        break;
      }
    }
  }, [errors, setActive]);

  const panels: Record<MedicationTab, ReactNode> = {
    Basics: (
      <div className="fields">
        <EditorInput className="wide" label="Name" name="name" defaultValue={row?.name} required errors={errors} />
        <div>
          <EditorInput label="Required daily count" name="requiredCount" type="number" min="0" defaultValue={row?.requiredCount}
            aria-describedby={dailyCountHelp} required errors={errors} />
          <small className="muted" id={dailyCountHelp}>0 means no doses are scheduled unless overridden for a patient or day.</small>
        </div>
        <EditorInput label="Daily maximum" name="dailyMaximum" type="number" min="1" defaultValue={row?.dailyMaximum} required errors={errors} />
      </div>
    ),
    Details: (
      <div className="fields">
        <label className="wide">Strength and form<input name="strengthForm" defaultValue={row?.strengthForm} placeholder="Optional" /></label>
        <label className="wide">Dose instructions<textarea name="doseInstructions" defaultValue={row?.doseInstructions} placeholder="Optional" /></label>
      </div>
    ),
    Timing: (
      <>
        <div className="fields">
          <EditorInput label="Minimum interval (minutes)" name="minIntervalMinutes" type="number" min="0"
            defaultValue={row?.minIntervalMinutes ?? ''} placeholder="No minimum" errors={errors} />
          <EditorInput label="Maximum interval (minutes)" name="maxIntervalMinutes" type="number" min="0"
            defaultValue={row?.maxIntervalMinutes ?? ''} placeholder="No maximum" errors={errors} />
        </div>
        <RuleRows<LocalWindow> title="Allowed windows" noun="window" path="allowedWindows" errors={errors}
          initial={row?.allowedWindows ?? []} blank={{ start: '', end: '' }}>
          {(window, messages) => (
            <>
              <EditorTimeField label="Window start" name="windowStart" defaultValue={window.start} required
                messages={messages('start')} />
              <EditorTimeField label="Window end" name="windowEnd" defaultValue={window.end} required
                messages={messages('end')} />
            </>
          )}
        </RuleRows>
        <div>
          <label>Window timing preference
            <select name={catalog ? 'windowTimingPreference' : 'windowTimingOverride'}
              defaultValue={catalog ? (row ? row.windowTimingPreference ?? 'any' : 'prefer-start') : windowTimingOverride ?? ''}
              aria-describedby={catalog ? undefined : timingHelp}>
              {!catalog && <option value="">{patientWindowTimingLabel(undefined, clinicMedication)}</option>}
              <option value="prefer-start">{catalog ? windowTimingLabels['prefer-start'] : patientWindowTimingLabel('prefer-start')}</option>
              <option value="any">{catalog ? windowTimingLabels.any : patientWindowTimingLabel('any')}</option>
            </select>
          </label>
          {!catalog && <small className="muted" id={timingHelp}>
            Following the clinic default uses the latest catalog preference for new schedules.
          </small>}
        </div>
        <RuleRows<string> title="Fixed times" noun="fixed time" path="fixedTimes" errors={errors} initial={row?.fixedTimes ?? []} blank="">
          {(time, messages) => <EditorTimeField label="Fixed time" name="fixedTime" defaultValue={time} step={1800} required
            messages={messages()} />}
        </RuleRows>
      </>
    ),
    Separation: <SeparationFields row={row} rows={rows} errors={errors} />,
  };

  return (
    <>
      <div className="tabs medication-tabs" role="tablist" aria-label="Medication sections">
        {tabs.map((tab, index) => <button key={tab} id={tabId(tab)} type="button" role="tab"
          aria-selected={tab === active} aria-controls={panelId(tab)} tabIndex={tab === active ? 0 : -1}
          onClick={() => setActive(tab)} onKeyDown={(event) => {
            let next: number;
            switch (event.key) {
              case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break;
              case 'ArrowRight': next = (index + 1) % tabs.length; break;
              case 'Home': next = 0; break;
              case 'End': next = tabs.length - 1; break;
              default: return;
            }
            event.preventDefault();
            const nextTab = tabs[next]!;
            setActive(nextTab);
            document.getElementById(tabId(nextTab))?.focus();
          }}>{tab}</button>)}
      </div>
      {tabs.map((tab) => <div key={tab} id={panelId(tab)} role="tabpanel" aria-labelledby={tabId(tab)}
        hidden={tab !== active} tabIndex={0} onInvalid={(event) => {
          if (!event.currentTarget.hidden) return;
          const firstInvalid = event.currentTarget.closest('form')?.querySelector(':is(input, select, textarea):invalid');
          // Reveal the first invalid control before the browser tries to focus it.
          if (event.target === firstInvalid) flushSync(() => setActive(tab));
          else event.preventDefault();
        }}>
        {panels[tab]}
      </div>)}
    </>
  );
}

function MedicationEditor({ row, rows, errors, header, busy, backToList, renderForm }: CatalogEditorProps<Medication>) {
  const [active, setActive] = useState<MedicationTab>('Basics');
  return <>
    {row && <Breadcrumb
      parent={<button type="button" onClick={backToList} disabled={busy}>Medications</button>}
      record={<button type="button" onClick={() => setActive('Basics')} disabled={busy}>{row.name}</button>}
      current={active} />}
    {header}
    {renderForm(<MedicationFields row={row} rows={rows} errors={errors} active={active} setActive={setActive} catalog />)}
  </>;
}

function duration(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  const parts = [];
  if (hours) parts.push(`${hours} hour${hours === 1 ? '' : 's'}`);
  if (remainder || !hours) parts.push(`${remainder} minute${remainder === 1 ? '' : 's'}`);
  return parts.join(' ');
}

function MedicationDetails({ row, rows }: { row: Immutable<Medication>; rows: Immutable<Medication[]> }) {
  return <div className="card medication-details">
    {row.strengthForm && <p>{row.strengthForm}</p>}
    {row.doseInstructions && <p className="medication-instructions">{row.doseInstructions}</p>}
    <h2>Schedule</h2>
    <dl>
      <div><dt>Required doses per day</dt><dd>{row.requiredCount}</dd></div>
      <div><dt>Maximum doses per day</dt><dd>{row.dailyMaximum}</dd></div>
      {row.minIntervalMinutes !== null && <div><dt>Minimum time between doses</dt><dd>{duration(row.minIntervalMinutes)}</dd></div>}
      {row.maxIntervalMinutes !== null && <div><dt>Maximum time between doses</dt><dd>{duration(row.maxIntervalMinutes)}</dd></div>}
      {row.allowedWindows.length > 0 && <div><dt>Allowed windows</dt><dd>{row.allowedWindows.map(formatWindow).join(', ')}</dd></div>}
      {row.windowTimingPreference === 'prefer-start' && <div><dt>Window timing preference</dt><dd>Prefer start of window</dd></div>}
      {row.fixedTimes.length > 0 && <div><dt>Fixed times</dt><dd>{row.fixedTimes.map(formatTime).join(', ')}</dd></div>}
      {row.separations.length > 0 && <div><dt>Separation</dt><dd>{row.separations.map((pair) => `${rows.find((target) => target.id === pair.medicationId)?.name ?? pair.medicationId}: ${duration(pair.minimumMinutes)}`).join(', ')}</dd></div>}
    </dl>
  </div>;
}

export function Medications() {
  return (
    <Catalog<Medication, MedicationInput>
      path="/medications"
      title="Medications"
      noun="medication"
      standaloneEditor
      readForm={readMedication}
      renderEditor={(props) => <MedicationEditor key={props.row?.id} {...props} />}
      renderDetails={(row, rows) => <MedicationDetails row={row} rows={rows} />}
      summarize={(row) => [row.strengthForm, `${row.requiredCount} required daily`, `${row.dailyMaximum} maximum`].filter(Boolean).join(' · ')}
    />
  );
}
