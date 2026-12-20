import { useLayoutEffect, useRef, type ReactNode } from 'react';

function revealCurrentTab(bar: HTMLElement) {
  const tabs = bar.querySelector<HTMLElement>('[role="tablist"]');
  const selected = tabs?.querySelector('[aria-selected="true"]');
  if (!tabs || !selected) return;
  const strip = tabs.getBoundingClientRect();
  const tab = selected.getBoundingClientRect();
  if (tab.left < strip.left) tabs.scrollLeft += Math.floor(tab.left - strip.left);
  if (tab.right > strip.right) tabs.scrollLeft += Math.ceil(tab.right - strip.right);
}

export function PatientContext({ children }: { children: ReactNode }) {
  const start = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLElement>(null);
  const reserve = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const marker = start.current;
    const header = bar.current;
    const spacer = reserve.current;
    if (!marker || !header || !spacer) return;
    const root = document.documentElement;
    let expandedHeight = 0;
    let compactHeight = 0;
    let compactTop = 0;
    let canPin = false;
    let compact = false;

    const syncSpacing = () => {
      spacer.style.height = compact ? Math.max(0, expandedHeight - compactHeight) + 'px' : '';
    };

    const update = () => {
      // Shrink once the compact band can cover the remaining expanded header space.
      const collapseAt = marker.getBoundingClientRect().top + expandedHeight - compactHeight;
      const pinned = canPin && collapseAt <= compactTop;
      if (pinned === compact) return;
      compact = pinned;
      header.toggleAttribute('data-compact', compact);
      syncSpacing();
      if (compact) revealCurrentTab(header);
    };

    const measure = () => {
      // Measure both layouts on resize so the workspace keeps its document position.
      header.removeAttribute('data-compact');
      expandedHeight = header.getBoundingClientRect().height;
      header.setAttribute('data-compact', '');
      compactHeight = header.getBoundingClientRect().height;
      header.toggleAttribute('data-compact', compact);
      compactTop = Number.parseFloat(getComputedStyle(header).top);
      const bottom = Number.parseFloat(root.style.getPropertyValue('--staff-nav-height')) || 0;
      canPin = window.innerHeight - compactTop - bottom - compactHeight >= 120;
      // A jump from the expanded view must also clear the bar that will pin after scrolling.
      if (canPin) root.style.setProperty('--patient-context-height', compactHeight + 'px');
      else root.style.removeProperty('--patient-context-height');
      syncSpacing();
      update();
      if (compact) revealCurrentTab(header);
    };

    measure();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(header);
    const masthead = document.querySelector('.app-header');
    if (masthead) observer?.observe(masthead);
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', measure);
      root.style.removeProperty('--patient-context-height');
      header.removeAttribute('data-compact');
      spacer.style.height = '';
    };
  }, []);

  return <>
    <div ref={start} aria-hidden="true" />
    <header ref={bar} className="patient-context">
      <div className="patient-context-bar">{children}</div>
    </header>
    <div ref={reserve} aria-hidden="true" />
  </>;
}
