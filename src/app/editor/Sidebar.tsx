import { Suspense, lazy, useEffect, useRef, useState, type ComponentType, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { useMessages } from '../../i18n';
import { ErrorBoundary } from '../ErrorBoundary';
import { useEditor, type Tab } from '../store';
import { Icon } from '../ui';
import { editorMessages } from './messages';
import { RoutePanel } from './RoutePanel';

const TABS: readonly Tab[] = ['route', 'style', 'timing', 'titles', 'export'];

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

/** On narrow screens the sidebar is a bottom sheet with three resting heights; each height is defined in editor.css. */
type Sheet = 'collapsed' | 'half' | 'full';
const SHEETS: readonly Sheet[] = ['collapsed', 'half', 'full'];
const SHEET_LAYOUT = '(max-width: 899px)';
const SHEET_DRAG_SLOP = 6;
/** Pixels per millisecond above which a release counts as a flick towards the next height. */
const SHEET_FLICK_SPEED = 0.4;
/** A drag ends with a click on whatever is under the finger; clicks this soon after are part of the drag. */
const CLICK_AFTER_DRAG_MS = 400;

interface SheetDrag {
  pointerId: number;
  startY: number;
  startHeight: number;
  /** Resting heights in pixels, measured when the drag begins. Null until the press has moved far enough to be a drag. */
  heights: Record<Sheet, number> | null;
  lastY: number;
  lastTime: number;
  /** Upward speed of the last move, in pixels per millisecond. */
  speed: number;
}

function PanelFailure() {
  const t = useMessages(editorMessages);
  return (
    <p className="sidebar__failure" role="alert">
      {t.panelFailed}
    </p>
  );
}

export function Sidebar() {
  const t = useMessages(editorMessages);
  const tab = useEditor((state) => state.tab);
  const Panel = PANELS[tab];
  const routeEditing = useEditor((state) => state.routeEditLegId !== null);
  const [sheet, setSheet] = useState<Sheet>('half');
  /** While a route is edited the sheet makes room for the map; opened again, it stays open until editing ends.
   *  The sheet as it was comes back afterwards. */
  const [routeEditSheet, setRouteEditSheet] = useState<Sheet>('collapsed');
  const shown = routeEditing ? routeEditSheet : sheet;
  const changeSheet = routeEditing ? setRouteEditSheet : setSheet;
  const sidebarRef = useRef<HTMLElement>(null);
  const sheetDrag = useRef<SheetDrag | null>(null);
  const dragEndedAt = useRef(-Infinity);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      for (const load of Object.values(panelLoaders)) load().catch(() => undefined);
    }, PANEL_WARMUP_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!routeEditing) setRouteEditSheet('collapsed');
  }, [routeEditing]);

  // A tab chosen from elsewhere (the export button, a stop pressed on the map) has to be visible.
  useEffect(() => {
    const open = (current: Sheet): Sheet => (current === 'collapsed' ? 'half' : current);
    if (useEditor.getState().routeEditLegId !== null) setRouteEditSheet(open);
    else setSheet(open);
  }, [tab]);

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = TABS[(TABS.indexOf(tab) + step + TABS.length) % TABS.length];
    useEditor.getState().setTab(next);
    event.currentTarget.querySelector<HTMLElement>(`#editor-tab-${next}`)?.focus();
  };

  const onHeadPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const sidebar = sidebarRef.current;
    // While a leg is drawn the sheet's height follows the map, not the handle.
    if (!sidebar || !event.isPrimary || event.button !== 0 || sheetDrag.current || !window.matchMedia(SHEET_LAYOUT).matches || useEditor.getState().drawingLegId) return;
    sheetDrag.current = { pointerId: event.pointerId, startY: event.clientY, startHeight: sidebar.offsetHeight, heights: null, lastY: event.clientY, lastTime: event.timeStamp, speed: 0 };
  };

  const onHeadPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = sheetDrag.current;
    const sidebar = sidebarRef.current;
    if (!drag || !sidebar || event.pointerId !== drag.pointerId) return;
    if (!drag.heights) {
      if (Math.abs(event.clientY - drag.startY) <= SHEET_DRAG_SLOP) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      // Set first: with the height transition still on, each measurement would read a height in mid-animation.
      sidebar.setAttribute('data-dragging', '');
      const heights = {} as Record<Sheet, number>;
      for (const candidate of SHEETS) {
        sidebar.dataset.sheet = candidate;
        heights[candidate] = sidebar.offsetHeight;
      }
      sidebar.dataset.sheet = shown;
      drag.heights = heights;
    }
    const elapsed = event.timeStamp - drag.lastTime;
    if (elapsed > 0) drag.speed = (drag.lastY - event.clientY) / elapsed;
    drag.lastY = event.clientY;
    drag.lastTime = event.timeStamp;
    const height = Math.min(drag.heights.full, Math.max(drag.heights.collapsed, drag.startHeight + drag.startY - event.clientY));
    sidebar.style.height = `${height}px`;
  };

  const endHeadDrag = (event: PointerEvent<HTMLDivElement>) => {
    const drag = sheetDrag.current;
    const sidebar = sidebarRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    sheetDrag.current = null;
    const heights = drag.heights;
    if (!heights || !sidebar) return;
    dragEndedAt.current = event.timeStamp;
    const height = sidebar.offsetHeight;
    let target: Sheet = 'half';
    if (drag.speed > SHEET_FLICK_SPEED) target = height > heights.half ? 'full' : 'half';
    else if (drag.speed < -SHEET_FLICK_SPEED) target = height < heights.half ? 'collapsed' : 'half';
    else for (const candidate of SHEETS) if (Math.abs(heights[candidate] - height) < Math.abs(heights[target] - height)) target = candidate;
    sidebar.removeAttribute('data-dragging');
    sidebar.style.height = '';
    changeSheet(target);
  };

  const onHeadClickCapture = (event: MouseEvent<HTMLDivElement>) => {
    if (event.timeStamp - dragEndedAt.current > CLICK_AFTER_DRAG_MS) return;
    event.stopPropagation();
    event.preventDefault();
  };

  return (
    <>
      <aside className="sidebar" ref={sidebarRef} data-sheet={shown}>
        <div
          className="sidebar__head"
          onPointerDown={onHeadPointerDown}
          onPointerMove={onHeadPointerMove}
          onPointerUp={endHeadDrag}
          onPointerCancel={endHeadDrag}
          onClickCapture={onHeadClickCapture}
        >
          <button
            type="button"
            className="sidebar__grip"
            aria-label={shown === 'collapsed' ? t.showEditMenu : t.hideEditMenu}
            aria-expanded={shown !== 'collapsed'}
            aria-controls="editor-tabpanel"
            onClick={() => changeSheet(shown === 'collapsed' ? 'half' : 'collapsed')}
          />
          <div className="sidebar__tabs" role="tablist" aria-label={t.editMenu} onKeyDown={onTabKeyDown}>
            {TABS.map((id) => (
              <button
                key={id}
                type="button"
                role="tab"
                id={`editor-tab-${id}`}
                className="sidebar__tab"
                aria-selected={id === tab}
                aria-controls="editor-tabpanel"
                tabIndex={id === tab ? 0 : -1}
                onClick={() => {
                  useEditor.getState().setTab(id);
                  if (shown === 'collapsed') changeSheet('half');
                }}
              >
                {t.tabs[id]}
              </button>
            ))}
          </div>
        </div>
        <div className="sidebar__body" role="tabpanel" id="editor-tabpanel" aria-labelledby={`editor-tab-${tab}`}>
          <ErrorBoundary key={tab} fallback={<PanelFailure />}>
            <Suspense fallback={null}>
              <Panel />
            </Suspense>
          </ErrorBoundary>
        </div>
      </aside>
      {/* Over the bottom of the map: a closed sheet, or one that made room for route editing, is always one tap away. */}
      {shown === 'collapsed' ? (
        <button type="button" className="sheet-restore" title={t.showEditMenu} aria-controls="editor-tabpanel" aria-expanded={false} onClick={() => changeSheet('half')}>
          <Icon name="chevron" size={16} className="sheet-restore__icon" />
          {t.editMenu}
        </button>
      ) : null}
    </>
  );
}
