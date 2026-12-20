import type { CatalogRecord, FieldError } from '@medspread/contracts';
import { type Immutable, useHookstate } from '@hookstate/core';
import { useId, useLayoutEffect, useMemo, useRef, type FormEvent, type ReactNode } from 'react';
import { ApiError, apiRequest, jsonRequest } from '../api';
import { errorMessage, LoadError, useResource } from './resource';

type NamedRecord = CatalogRecord & { name: string };

export interface CatalogEditorProps<T extends NamedRecord> {
  row: Immutable<T> | undefined;
  rows: Immutable<T[]>;
  errors: readonly FieldError[];
  header: ReactNode;
  busy: boolean;
  backToList: () => void;
  renderForm: (fields: ReactNode) => ReactNode;
}

interface CatalogProps<T extends NamedRecord, Input extends object> {
  path: string;
  title: string;
  noun: string;
  standaloneEditor?: boolean;
  headingLevel?: 1 | 2;
  allowCreate?: boolean;
  revision?: number;
  renderEditor: (props: CatalogEditorProps<T>) => ReactNode;
  renderDetails?: (row: Immutable<T>, rows: Immutable<T[]>) => ReactNode;
  readForm: (form: FormData) => Input;
  summarize: (row: Immutable<T>) => ReactNode;
  compare?: (left: Immutable<T>, right: Immutable<T>) => number;
}

export function Catalog<T extends NamedRecord, Input extends object>({
  path, title, noun, standaloneEditor = false, headingLevel = 1, allowCreate = true, revision = 0, renderEditor, renderDetails, readForm, summarize, compare,
}: CatalogProps<T, Input>) {
  const resource = useResource<T[]>(path, [], true, revision);
  const ui = useHookstate({
    editing: null as string | null, archiving: null as string | null, busy: false, stale: false, failure: '', fieldErrors: [] as FieldError[],
  });
  const selected = useHookstate<string | null>(null);
  const loading = resource.loading.get();
  const loadError = resource.failure.get();
  const rows = resource.data.get({ noproxy: true });
  const { active, archived } = useMemo(() => {
    const ordered = compare ? [...rows].sort(compare) : rows;
    return {
      active: ordered.filter((row) => !row.archivedAt),
      archived: ordered.filter((row) => row.archivedAt),
    };
  }, [compare, rows]);
  const editing = ui.editing.get();
  const archiving = ui.archiving.get();
  const busy = ui.busy.get();
  const stale = ui.stale.get();
  const actionsDisabled = busy || editing !== null || archiving !== null;
  const error = ui.failure.get();
  const current = active.find((row) => row.id === editing);
  const selectedId = selected.get();
  const detail = active.find((row) => row.id === selectedId);
  const detailScreen = !!detail && editing === null;
  const editorScreen = standaloneEditor && editing !== null;
  const editTitle = (current ? 'Edit ' : 'Add ') + noun;
  const heading = useRef<HTMLHeadingElement>(null);
  const Heading = headingLevel === 1 ? 'h1' : 'h2';
  const screen = editorScreen ? 'editor' : detailScreen ? 'detail' : 'list';
  const previousScreen = useRef(screen);
  const archivePrompt = useId();
  const archiveCancel = useRef<HTMLButtonElement>(null);
  const archivedHeading = useRef<HTMLHeadingElement>(null);
  const archiveTriggerId = useRef('');

  useLayoutEffect(() => {
    if (previousScreen.current !== screen) {
      previousScreen.current = screen;
      heading.current?.focus();
    }
  }, [screen]);

  useLayoutEffect(() => {
    if (archiving !== null) {
      if (!busy) archiveCancel.current?.focus();
    } else if (archiveTriggerId.current && !busy) {
      (document.getElementById(archiveTriggerId.current) ?? archivedHeading.current)?.focus();
      archiveTriggerId.current = '';
    }
  }, [archiving, busy]);

  function edit(id: string | null) {
    ui.merge({ editing: id, stale: false, failure: '', fieldErrors: [] });
  }

  function replace(saved: T) {
    resource.data.set((previous) => [
      ...previous.filter((row) => row.id !== saved.id), saved,
    ].sort((left, right) => left.name.localeCompare(right.name)));
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (ui.busy.get() || ui.stale.get()) return;
    const form = new FormData(event.currentTarget);
    ui.merge({ busy: true, failure: '', fieldErrors: [] });
    try {
      const input = readForm(form);
      let saved: T;
      if (current) {
        const { id, archivedAt, ...expected } = current;
        if (archivedAt) return;
        saved = await apiRequest<T>(path + '/' + id, jsonRequest('PUT', { ...input, expected }));
      } else {
        saved = await apiRequest<T>(path, jsonRequest('POST', input));
      }
      replace(saved);
      edit(null);
    } catch (error) {
      const stale = Boolean(current && error instanceof ApiError && error.status === 409);
      ui.merge({ stale, failure: errorMessage(error), fieldErrors: error instanceof ApiError ? error.fields : [] });
    } finally {
      ui.busy.set(false);
    }
  }

  async function archive(id: string) {
    if (ui.busy.get() || ui.archiving.get() !== id) return;
    const url = path + '/' + id;
    ui.busy.set(true);
    ui.failure.set('');
    try {
      await apiRequest<void>(url, { method: 'DELETE' });
      const archivedAt = new Date().toISOString();
      resource.data.set((previous) => previous.map((row) => row.id === id ? { ...row, archivedAt } : row));
      ui.archiving.set(null);
    } catch (error) {
      ui.failure.set(errorMessage(error));
    } finally {
      ui.busy.set(false);
    }
  }

  const plural = noun + 's';
  const header = <>
    <div className="page-heading">
      <Heading ref={heading} tabIndex={standaloneEditor ? -1 : undefined}>{editorScreen ? editTitle : detailScreen ? detail.name : title}</Heading>
      {detailScreen ? <button className="primary" type="button" disabled={loading || !!loadError} onClick={() => edit(detail.id)}>Edit</button> : allowCreate && !editorScreen && <button className="primary" type="button" onClick={() => edit('new')} disabled={loading || !!loadError || actionsDisabled}>
        Add {noun}
      </button>}
    </div>
    {loading && <p role="status">Loading {plural}…</p>}
    {loadError && <LoadError message={loadError} retry={resource.retry} />}
    {error && archiving === null && <p className="error" role="alert">{error}</p>}
  </>;
  const cancel = () => { if (stale) resource.retry(); edit(null); };
  const backToList = () => { selected.set(null); cancel(); };
  return (
    <div className="editor-surface">
      {detailScreen && <nav className="breadcrumb" aria-label="Breadcrumb">
        <ol role="list">
          <li><button type="button" onClick={backToList}>{title}</button></li>
          <li><span aria-hidden="true">›</span><span aria-current="page">{detail.name}</span></li>
        </ol>
      </nav>}
      {!editorScreen && header}
      {detailScreen && renderDetails?.(detail, rows)}
      {editing !== null && renderEditor({
        row: current, rows, errors: ui.fieldErrors.get({ noproxy: true }), busy, backToList,
        header: editorScreen ? header : null,
        renderForm: (fields) => <form key={editing} className="card editor" onSubmit={(event) => void save(event)}>
          <fieldset disabled={busy}>
            <legend className={editorScreen ? 'sr-only' : undefined}>{editTitle}</legend>
            {fields}
            <div className="actions editor-footer">
              <button className="primary" type="submit" disabled={stale}>Save {noun}</button>
              <button className="ghost" type="button" onClick={cancel}>{stale ? 'Discard draft and reload' : 'Cancel'}</button>
            </div>
          </fieldset>
        </form>,
      })}
      {!editorScreen && !detailScreen && !loading && !loadError && (
        <section className="card" aria-label={title}>
          {active.length === 0 && <p className="muted">{archived.length ? `No active ${plural}.` : `No ${plural} yet.`}</p>}
          {active.length > 0 && (
            <ul className="catalog-list">
              {active.map((row) => (
                <li key={row.id}>
                  <div>
                    <strong>{renderDetails ? <button className="catalog-name" type="button" disabled={actionsDisabled} onClick={() => selected.set(row.id)}>{row.name}</button> : row.name}</strong>
                    <p className="muted">{summarize(row)}</p>
                  </div>
                  {archiving === row.id ? <div>
                    <p id={archivePrompt}>Archive {row.name}?</p>
                    <div className="actions">
                      <button type="button" ref={archiveCancel} aria-describedby={archivePrompt} disabled={busy}
                        onClick={() => ui.merge({ archiving: null, failure: '' })}>Cancel</button>
                      <button className="ghost editor-danger" type="button" aria-describedby={archivePrompt} disabled={busy}
                        onClick={() => void archive(row.id)}>Confirm archive</button>
                    </div>
                    {error && <p className="error" role="alert">{error}</p>}
                  </div> : <div className="actions">
                    <button className="ghost" type="button" aria-label={'Edit ' + row.name} disabled={actionsDisabled} onClick={() => edit(row.id)}>Edit</button>
                    <button className="ghost editor-danger" id={`${archivePrompt}-${row.id}`} type="button" aria-label={'Archive ' + row.name}
                      disabled={actionsDisabled} onClick={(event) => {
                        archiveTriggerId.current = event.currentTarget.id;
                        ui.merge({ archiving: row.id, failure: '' });
                      }}>Archive</button>
                  </div>}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {!editorScreen && !detailScreen && archived.length > 0 && (
        <section className="card" aria-label={'Archived ' + plural}>
          <h2 ref={archivedHeading} tabIndex={-1}>Archived {plural}</h2>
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
    </div>
  );
}
