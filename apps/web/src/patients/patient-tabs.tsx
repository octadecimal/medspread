import type { ReactNode } from 'react';

const tabs = ['Schedule', 'Medications', 'Meetings', 'Settings'] as const;
export type PatientTab = typeof tabs[number];
const tabId = (tab: PatientTab) => 'patient-tab-' + tab.toLowerCase();
const panelId = (tab: PatientTab) => 'patient-panel-' + tab.toLowerCase();

export function PatientTabs({ active, select }: { active: PatientTab; select: (tab: PatientTab) => void }) {
  return <div className="tabs patient-tabs" role="tablist" aria-label="Patient day sections">
    {tabs.map((tab, index) => <button key={tab} id={tabId(tab)} type="button" role="tab"
      aria-selected={tab === active} aria-controls={panelId(tab)} tabIndex={tab === active ? 0 : -1}
      onClick={() => select(tab)} onKeyDown={(event) => {
        let next: PatientTab;
        switch (event.key) {
          case 'ArrowLeft': next = tabs[(index + tabs.length - 1) % tabs.length]!; break;
          case 'ArrowRight': next = tabs[(index + 1) % tabs.length]!; break;
          case 'Home': next = tabs[0]; break;
          case 'End': next = tabs[tabs.length - 1]!; break;
          default: return;
        }
        event.preventDefault();
        select(next);
        document.getElementById(tabId(next))?.focus();
      }}>{tab}</button>)}
  </div>;
}

export function PatientPanel({ tab, active, children }: { tab: PatientTab; active: PatientTab; children: ReactNode }) {
  return <div id={panelId(tab)} role="tabpanel" aria-labelledby={tabId(tab)} hidden={tab !== active} tabIndex={0}>
    {children}
  </div>;
}
