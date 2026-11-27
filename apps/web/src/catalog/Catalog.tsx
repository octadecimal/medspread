import type { CatalogRecord, FieldError } from '@medspread/contracts';
import { type Immutable, useHookstate } from '@hookstate/core';
import { useLayoutEffect, useRef, type FormEvent, type ReactNode } from 'react';
import { ApiError, apiRequest, jsonRequest } from '../api';
import { errorMessage, LoadError, useResource } from './resource';

type NamedRecord = CatalogRecord & { name: string };

export interface CatalogEditorProps<T extends NamedRecord> {
  row: Immutable<T> | undefined;
  rows: Immutable<T[]>;
  errors: readonly FieldError[];
  header: ReactNode;
  busy: boolean;
  cancel: () => void;
  renderForm: (fields: ReactNode) => ReactNode;
}

interface CatalogProps<T extends NamedRecord, Input> {
  path: string;
  title: string;
  noun: string;
  standaloneEditor?: boolean;
  debugSeed?: readonly (Input & { name: string })[];
  renderEditor: (props: CatalogEditorProps<T>) => ReactNode;
  readForm: (form: FormData) => Input;
  summarize: (row: Immutable<T>) => ReactNode;
}

export function Catalog<T extends NamedRecord, Input>({
  path, title, noun, standaloneEditor = false, debugSeed, renderEditor, readForm, summarize,
}: CatalogProps<T, Input>) {
  const resource = useResource<T[]>(path, []);
  const ui = useHookstate({ editing: null as string | null, busy: false, failure: '', fieldErrors: [] as FieldError[] });
  const loading = resource.loading.get();
  const loadError = resource.failure.get();
  const rows = resource.data.get({ noproxy: true });
  const active = rows.filter((row) => !row.archivedAt);
  const archived = rows.filter((row) => row.archivedAt);
  const editing = ui.editing.get();
  const busy = ui.busy.get();
  const error = ui.failure.get();
  const current = active.find((row) => row.id === editing);
  const editorScreen = standaloneEditor && editing !== null;
  const editTitle = (current ? 'Edit ' : 'Add ') + noun;
  const heading = useRef<HTMLHeadingElement>(null);
  const wasEditorScreen = useRef(false);

  useLayoutEffect(() => {
    if (wasEditorScreen.current !== editorScreen) {
      wasEditorScreen.current = editorScreen;
      heading.current?.focus();
    }
  }, [editorScreen]);

  function edit(id: string | null) {
    ui.merge({ editing: id, failure: '', fieldErrors: [] });
  }

  function replace(saved: T) {
    resource.data.set((previous) => [
      ...previous.filter((row) => row.id !== saved.id), saved,
    ].sort((left, right) => left.name.localeCompare(right.name)));
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (ui.busy.get()) return;
    const form = new FormData(event.currentTarget);
    ui.merge({ busy: true, failure: '', fieldErrors: [] });
    try {
      const url = current ? path + '/' + current.id : path;
      const saved = await apiRequest<T>(url, jsonRequest(current ? 'PUT' : 'POST', readForm(form)));
      replace(saved);
      edit(null);
    } catch (error) {
      ui.merge({ failure: errorMessage(error), fieldErrors: error instanceof ApiError ? error.fields : [] });
    } finally {
      ui.busy.set(false);
    }
  }

  async function archive(id: string) {
    if (ui.busy.get()) return;
    const url = path + '/' + id;
    ui.busy.set(true);
    ui.failure.set('');
    try {
      await apiRequest<void>(url, { method: 'DELETE' });
      replace(await apiRequest<T>(url));
    } catch (error) {
      ui.failure.set(errorMessage(error));
    } finally {
      ui.busy.set(false);
    }
  }

  async function seed() {
    if (ui.busy.get() || !debugSeed) return;
    ui.merge({ busy: true, failure: '' });
    try {
      // shortcut: Separate tabs can still race; add server-side uniqueness if concurrent seeding is needed.
      const latest = await apiRequest<T[]>(path);
      resource.data.set(latest);
      const names = new Set(latest.map((row) => row.name.trim().toLowerCase()));
      for (const input of debugSeed) {
        if (names.has(input.name.toLowerCase())) continue;
        replace(await apiRequest<T>(path, jsonRequest('POST', input)));
        names.add(input.name.toLowerCase());
      }
    } catch (error) {
      ui.failure.set(errorMessage(error));
    } finally {
      ui.busy.set(false);
    }
  }

  const plural = noun + 's';
  const header = <>
    <div className="page-heading">
      <h1 ref={heading} tabIndex={standaloneEditor ? -1 : undefined}>{editorScreen ? editTitle : title}</h1>
      {!editorScreen && <button className="primary" type="button" onClick={() => edit('new')} disabled={loading || !!loadError || editing !== null || busy}>
        Add {noun}
      </button>}
    </div>
    {loading && <p role="status">Loading {plural}…</p>}
    {loadError && <LoadError message={loadError} retry={resource.retry} />}
    {error && <p className="error" role="alert">{error}</p>}
  </>;
  const cancel = () => edit(null);
  return (
    <>
      {!editorScreen && header}
      {editing !== null && renderEditor({
        row: current, rows, errors: ui.fieldErrors.get({ noproxy: true }), busy, cancel,
        header: editorScreen ? header : null,
        renderForm: (fields) => <form key={editing} className="card editor" onSubmit={save}>
          <fieldset disabled={busy}>
            <legend className={editorScreen ? 'sr-only' : undefined}>{editTitle}</legend>
            {fields}
            <div className="actions">
              <button className="primary" type="submit">Save {noun}</button>
              <button type="button" onClick={cancel}>Cancel</button>
            </div>
          </fieldset>
        </form>,
      })}
      {!editorScreen && !loading && !loadError && (
        <section className="card" aria-label={title}>
          {active.length === 0 && <p className="muted">{archived.length ? `No active ${plural}.` : `No ${plural} yet.`}</p>}
          {active.length > 0 && (
            <ul className="catalog-list">
              {active.map((row) => (
                <li key={row.id}>
                  <div>
                    <strong>{row.name}</strong>
                    <p className="muted">{summarize(row)}</p>
                  </div>
                  <div className="actions">
                    <button type="button" aria-label={'Edit ' + row.name} disabled={busy || editing !== null} onClick={() => edit(row.id)}>Edit</button>
                    <button type="button" aria-label={'Archive ' + row.name} disabled={busy || editing !== null} onClick={() => void archive(row.id)}>Archive</button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {!editorScreen && archived.length > 0 && (
        <section className="card" aria-label={'Archived ' + plural}>
          <h2>Archived {plural}</h2>
          <ul className="catalog-list">
            {archived.map((row) => (
              <li key={row.id}>
                <div>
                  <strong>{row.name}</strong>
                  <p className="muted">{summarize(row)}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {!editorScreen && debugSeed && (
        <button className="muted border-transparent bg-transparent text-xs font-normal" type="button"
          disabled={loading || !!loadError || editing !== null || busy} onClick={() => void seed()}>
          Seed {plural}
        </button>
      )}
    </>
  );
}
