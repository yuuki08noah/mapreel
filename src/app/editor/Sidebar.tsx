import { Suspense, lazy, useEffect, type ComponentType, type KeyboardEvent } from 'react';
import { ErrorBoundary } from '../ErrorBoundary';
import { useEditor, type Tab } from '../store';
import { RoutePanel } from './RoutePanel';

const TABS: { id: Tab; label: string }[] = [
  { id: 'route', label: '경로' },
  { id: 'style', label: '스타일' },
  { id: 'timing', label: '타이밍' },
  { id: 'titles', label: '자막' },
  { id: 'export', label: '내보내기' },
];

// The other panels load on demand so their dependencies (encoder, style catalogue) stay out of the first editor paint.
const panelLoaders = {
  style: () => import('../panels/StylePanel').then((module) => ({ default: module.StylePanel })),
  timing: () => import('../panels/TimingPanel').then((module) => ({ default: module.TimingPanel })),
  titles: () => import('../panels/TitlesPanel').then((module) => ({ default: module.TitlesPanel })),
  export: () => import('../panels/ExportPanel').then((module) => ({ default: module.ExportPanel })),
};

const PANELS: Record<Tab, ComponentType> = {
  route: RoutePanel,
  style: lazy(panelLoaders.style),
  timing: lazy(panelLoaders.timing),
  titles: lazy(panelLoaders.titles),
  export: lazy(panelLoaders.export),
};

const PANEL_WARMUP_DELAY_MS = 1500;

const panelFailure = (
  <p className="sidebar__failure" role="alert">
    이 메뉴를 불러오지 못했어요. 다른 탭은 그대로 쓸 수 있어요.
  </p>
);

export function Sidebar() {
  const tab = useEditor((state) => state.tab);
  const Panel = PANELS[tab];

  useEffect(() => {
    const timer = window.setTimeout(() => {
      for (const load of Object.values(panelLoaders)) load().catch(() => undefined);
    }, PANEL_WARMUP_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, []);

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = TABS[(TABS.findIndex((candidate) => candidate.id === tab) + step + TABS.length) % TABS.length];
    useEditor.getState().setTab(next.id);
    event.currentTarget.querySelector<HTMLElement>(`#editor-tab-${next.id}`)?.focus();
  };

  return (
    <aside className="sidebar">
      <div className="sidebar__tabs" role="tablist" aria-label="편집 메뉴" onKeyDown={onTabKeyDown}>
        {TABS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`editor-tab-${id}`}
            className="sidebar__tab"
            aria-selected={id === tab}
            aria-controls="editor-tabpanel"
            tabIndex={id === tab ? 0 : -1}
            onClick={() => useEditor.getState().setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="sidebar__body" role="tabpanel" id="editor-tabpanel" aria-labelledby={`editor-tab-${tab}`}>
        <ErrorBoundary key={tab} fallback={panelFailure}>
          <Suspense fallback={null}>
            <Panel />
          </Suspense>
        </ErrorBoundary>
      </div>
    </aside>
  );
}
