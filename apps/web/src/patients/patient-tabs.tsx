import type { ReactNode } from 'react';

export const patientTabs = ['Schedule', 'Medications', 'Meetings', 'Settings', 'Week', 'Activity'] as const;
export type PatientTab = typeof patientTabs[number];
export const patientTabLabel = (tab: PatientTab) => tab === 'Meetings' ? 'Events' : tab;

export function patientUrl(id: string, tab: PatientTab, date = '') {
  return '/patients/' + encodeURIComponent(id) + '/' + tab.toLowerCase() + (date ? '?date=' + date : '');
}

const tabId = (tab: PatientTab) => 'patient-tab-' + tab.toLowerCase();
const panelId = (tab: PatientTab) => 'patient-panel-' + tab.toLowerCase();

export function PatientTabs({ active, select }: { active: PatientTab; select: (tab: PatientTab) => void }) {
  return <div className="tabs patient-tabs" role="tablist" aria-label="Patient day sections">
    {patientTabs.map((tab, index) => <button key={tab} id={tabId(tab)} type="button" role="tab"
      aria-selected={tab === active} aria-controls={panelId(tab)} tabIndex={tab === active ? 0 : -1}
      onClick={() => select(tab)} onKeyDown={(event) => {
        let next: PatientTab;
        switch (event.key) {
          case 'ArrowLeft': next = patientTabs[(index + patientTabs.length - 1) % patientTabs.length]!; break;
          case 'ArrowRight': next = patientTabs[(index + 1) % patientTabs.length]!; break;
          case 'Home': next = patientTabs[0]; break;
          case 'End': next = patientTabs[patientTabs.length - 1]!; break;
          default: return;
        }
        event.preventDefault();
        select(next);
        document.getElementById(tabId(next))?.focus();
      }}>{patientTabLabel(tab)}</button>)}
  </div>;
}

export function PatientPanel({ tab, active, children }: { tab: PatientTab; active: PatientTab; children: ReactNode }) {
  return <div id={panelId(tab)} role="tabpanel" aria-labelledby={tabId(tab)} hidden={tab !== active} tabIndex={0}>
    {children}
  </div>;
}
