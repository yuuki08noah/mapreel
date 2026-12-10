import { memo, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { FilmSettings, Leg, LngLat, PhotoRecord, Stop } from '../../core/types';
import { distanceKm, pathLengthKm } from '../geo';
import { useEditor } from '../store';
import { Icon, IconButton } from '../ui';
import { InlineText } from './InlineText';
import { MODE_OPTIONS, VEHICLE_OPTIONS, flagEmoji, formatDistance } from './labels';
import { MenuPicker } from './MenuPicker';
import { thumbUrl } from './thumbs';

const AUTO_SCROLL_EDGE = 48;
const AUTO_SCROLL_SPEED = 10;

interface StopRowProps {
  stop: Stop;
  index: number;
  selected: boolean;
  firstPhoto: PhotoRecord | undefined;
}

const StopRow = memo(function StopRow({ stop, index, selected, firstPhoto }: StopRowProps) {
  const photoCount = stop.photoIds.length;
  const flag = flagEmoji(stop.countryCode);
  return (
    <div className="stop-row" data-selected={selected || undefined} onClick={() => useEditor.getState().select({ kind: 'stop', index })}>
      <button
        type="button"
        className="stop-row__handle"
        data-drag-handle
        data-part="handle"
        aria-label={`${stop.name} 순서 바꾸기`}
        title="끌어서 순서 바꾸기 (Alt+↑↓)"
      >
        <Icon name="drag" size={16} />
      </button>
      <span className="stop-row__badge">{index + 1}</span>
      <InlineText
        className="stop-row__name"
        data-part="name"
        value={stop.name}
        label={`${index + 1}번째 장소 이름`}
        onCommit={(name) => useEditor.getState().updateStop(index, { name })}
      />
      {flag ? (
        <span className="stop-row__flag" role="img" aria-label={stop.countryName ?? stop.countryCode} title={stop.countryName}>
          {flag}
        </span>
      ) : null}
      {photoCount > 0 ? (
        <span className="stop-row__photos" title={`사진 ${photoCount}장`}>
          {firstPhoto ? <img src={thumbUrl(firstPhoto)} alt="" width={20} height={20} decoding="async" /> : <Icon name="photo" size={16} />}
          <span aria-label={`사진 ${photoCount}장`}>{photoCount}</span>
        </span>
      ) : null}
      <IconButton
        label={`${stop.name} 삭제`}
        icon="trash"
        data-part="delete"
        onClick={(event) => {
          event.stopPropagation();
          useEditor.getState().removeStop(index);
        }}
      />
    </div>
  );
});

interface LegRowProps {
  leg: Leg;
  index: number;
  selected: boolean;
  notice: string | undefined;
  units: FilmSettings['units'];
  from: LngLat;
  to: LngLat;
}

const LegRow = memo(function LegRow({ leg, index, selected, notice, units, from, to }: LegRowProps) {
  const kilometers = leg.geometry.length >= 2 ? pathLengthKm(leg.geometry) : distanceKm(from, to);
  return (
    <div className="leg-row" data-selected={selected || undefined} data-status={leg.status} onClick={() => useEditor.getState().select({ kind: 'leg', index })}>
      <MenuPicker label="이동 수단" value={leg.mode} options={MODE_OPTIONS} onChange={(mode) => useEditor.getState().updateLeg(index, { mode })} />
      <MenuPicker
        label="지도에 보일 탈것"
        prefix="탈것"
        value={leg.vehicle}
        options={VEHICLE_OPTIONS}
        onChange={(vehicle) => useEditor.getState().updateLeg(index, { vehicle })}
      />
      <span className="leg-row__distance">{formatDistance(kilometers, units)}</span>
      <span className="leg-row__status">
        {leg.status === 'pending' ? (
          <span className="spinner" role="status" aria-label="경로 찾는 중" />
        ) : notice ? (
          <button
            type="button"
            className="leg-row__warning"
            aria-label={`${notice}. 다시 찾기`}
            title={`${notice}. 누르면 다시 찾아요.`}
            onClick={(event) => {
              event.stopPropagation();
              useEditor.getState().rerouteLeg(index);
            }}
          >
            <Icon name="warning" size={16} />
          </button>
        ) : null}
      </span>
    </div>
  );
});

interface DragSession {
  pointerId: number;
  handle: HTMLElement;
  fromIndex: number;
  targetIndex: number;
  startClientY: number;
  clientY: number;
  startScrollTop: number;
  slotHeight: number;
  items: HTMLElement[];
  scroller: HTMLElement | null;
  scrollFrame: number;
  cancelOnEscape: (event: globalThis.KeyboardEvent) => void;
}

function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const overflow = getComputedStyle(parent).overflowY;
    if (overflow === 'auto' || overflow === 'scroll') return parent;
  }
  return null;
}

export function StopList() {
  const stops = useEditor((state) => state.film?.stops);
  const legs = useEditor((state) => state.film?.legs);
  const units = useEditor((state) => state.film?.settings.units ?? 'km');
  const selection = useEditor((state) => state.selection);
  const legNotices = useEditor((state) => state.legNotices);
  const photos = useEditor((state) => state.photos);

  const listRef = useRef<HTMLOListElement>(null);
  const drag = useRef<DragSession | null>(null);
  const focusAfterMove = useRef<{ stopId: string; part: string } | null>(null);
  const [announcement, setAnnouncement] = useState('');

  // React re-inserts a row that moved down, which drops focus; put it back on the same control.
  useLayoutEffect(() => {
    const target = focusAfterMove.current;
    if (!target) return;
    focusAfterMove.current = null;
    listRef.current?.querySelector<HTMLElement>(`[data-stop-id="${target.stopId}"] [data-part="${target.part}"]`)?.focus();
  }, [stops]);

  if (!stops || !legs) return null;

  const positionDrag = (session: DragSession) => {
    const scrolled = session.scroller ? session.scroller.scrollTop - session.startScrollTop : 0;
    const lowest = -session.fromIndex * session.slotHeight;
    const highest = (session.items.length - 1 - session.fromIndex) * session.slotHeight;
    const offset = Math.min(highest, Math.max(lowest, session.clientY - session.startClientY + scrolled));
    session.items[session.fromIndex].style.transform = `translateY(${offset}px)`;
    const targetIndex = session.fromIndex + Math.round(offset / session.slotHeight);
    if (targetIndex === session.targetIndex) return;
    session.targetIndex = targetIndex;
    for (let index = 0; index < session.items.length; index++) {
      if (index === session.fromIndex) continue;
      const shift =
        index > session.fromIndex && index <= targetIndex ? -session.slotHeight : index < session.fromIndex && index >= targetIndex ? session.slotHeight : 0;
      session.items[index].style.transform = shift ? `translateY(${shift}px)` : '';
    }
  };

  const autoScroll = () => {
    const session = drag.current;
    if (!session?.scroller) return;
    session.scrollFrame = 0;
    const bounds = session.scroller.getBoundingClientRect();
    const direction = session.clientY < bounds.top + AUTO_SCROLL_EDGE ? -1 : session.clientY > bounds.bottom - AUTO_SCROLL_EDGE ? 1 : 0;
    if (direction === 0) return;
    const before = session.scroller.scrollTop;
    session.scroller.scrollTop += direction * AUTO_SCROLL_SPEED;
    if (session.scroller.scrollTop === before) return;
    positionDrag(session);
    session.scrollFrame = requestAnimationFrame(autoScroll);
  };

  const endDrag = (apply: boolean) => {
    const session = drag.current;
    if (!session) return;
    drag.current = null;
    cancelAnimationFrame(session.scrollFrame);
    window.removeEventListener('keydown', session.cancelOnEscape, true);
    if (session.handle.hasPointerCapture(session.pointerId)) session.handle.releasePointerCapture(session.pointerId);
    listRef.current?.removeAttribute('data-dragging');
    for (const item of session.items) {
      item.style.transform = '';
      item.removeAttribute('data-dragged');
    }
    if (apply && session.targetIndex !== session.fromIndex) useEditor.getState().moveStop(session.fromIndex, session.targetIndex);
  };

  const onPointerDown = (event: PointerEvent<HTMLOListElement>) => {
    const handle = (event.target as HTMLElement).closest<HTMLElement>('[data-drag-handle]');
    const list = listRef.current;
    if (!handle || !list || event.button !== 0 || drag.current || stops.length < 2) return;
    const items = Array.from(list.children) as HTMLElement[];
    const fromIndex = items.findIndex((item) => item.contains(handle));
    if (fromIndex < 0) return;
    handle.setPointerCapture(event.pointerId);
    const scroller = scrollParent(list);
    const session: DragSession = {
      pointerId: event.pointerId,
      handle,
      fromIndex,
      targetIndex: fromIndex,
      startClientY: event.clientY,
      clientY: event.clientY,
      startScrollTop: scroller?.scrollTop ?? 0,
      slotHeight: items[1].offsetTop - items[0].offsetTop,
      items,
      scroller,
      scrollFrame: 0,
      // Held on the session so the exact listener is removed even if the list re-rendered mid-drag.
      cancelOnEscape: (keyEvent) => {
        if (keyEvent.key !== 'Escape') return;
        keyEvent.stopPropagation();
        endDrag(false);
      },
    };
    drag.current = session;
    list.setAttribute('data-dragging', '');
    items[fromIndex].setAttribute('data-dragged', '');
    window.addEventListener('keydown', session.cancelOnEscape, true);
  };

  const onPointerMove = (event: PointerEvent<HTMLOListElement>) => {
    const session = drag.current;
    if (!session || event.pointerId !== session.pointerId) return;
    session.clientY = event.clientY;
    positionDrag(session);
    if (!session.scrollFrame) session.scrollFrame = requestAnimationFrame(autoScroll);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLOListElement>) => {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
    const target = event.target as HTMLElement;
    const item = target.closest<HTMLElement>('[data-stop-id]');
    const part = target.closest<HTMLElement>('[data-part]')?.dataset.part;
    const fromIndex = stops.findIndex((stop) => stop.id === item?.dataset.stopId);
    const toIndex = fromIndex + (event.key === 'ArrowUp' ? -1 : 1);
    if (fromIndex < 0 || !part) return;
    event.preventDefault();
    if (toIndex < 0 || toIndex >= stops.length) return;
    focusAfterMove.current = { stopId: stops[fromIndex].id, part };
    useEditor.getState().moveStop(fromIndex, toIndex);
    setAnnouncement(`${stops[fromIndex].name}, ${stops.length}곳 중 ${toIndex + 1}번째로 옮겼어요`);
  };

  let totalKilometers = 0;
  for (let index = 0; index < legs.length; index++) {
    const leg = legs[index];
    totalKilometers += leg.geometry.length >= 2 ? pathLengthKm(leg.geometry) : distanceKm(stops[index].lngLat, stops[index + 1].lngLat);
  }

  return (
    <div className="stop-list">
      <p className="stop-list__summary">
        장소 {stops.length}곳{legs.length > 0 ? <span>총 {formatDistance(totalKilometers, units)}</span> : null}
      </p>
      <ol
        className="stop-list__items"
        ref={listRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => endDrag(true)}
        onPointerCancel={() => endDrag(false)}
        onKeyDown={onKeyDown}
      >
        {stops.map((stop, index) => {
          const leg: Leg | undefined = legs[index];
          const nextStop: Stop | undefined = stops[index + 1];
          return (
            <li key={stop.id} className="stop-list__item" data-stop-id={stop.id}>
              <StopRow
                stop={stop}
                index={index}
                selected={selection?.kind === 'stop' && selection.index === index}
                firstPhoto={stop.photoIds.length > 0 ? photos[stop.photoIds[0]] : undefined}
              />
              {leg && nextStop ? (
                <LegRow
                  leg={leg}
                  index={index}
                  selected={selection?.kind === 'leg' && selection.index === index}
                  notice={legNotices[leg.id]}
                  units={units}
                  from={stop.lngLat}
                  to={nextStop.lngLat}
                />
              ) : null}
            </li>
          );
        })}
      </ol>
      <p className="visually-hidden" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}
