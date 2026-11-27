import type { ReactNode } from 'react';

export function Breadcrumb({ parent, record, current }: { parent: ReactNode; record: ReactNode; current: string }) {
  return <nav className="breadcrumb" aria-label="Breadcrumb">
    <ol role="list">
      <li>{parent}</li>
      <li><span aria-hidden="true">›</span>{record}</li>
      <li><span aria-hidden="true">›</span><span aria-current="page">{current}</span></li>
    </ol>
  </nav>;
}
