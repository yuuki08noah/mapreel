import { memo, useCallback, useLayoutEffect, useRef, useState, type ChangeEvent, type KeyboardEvent, type PointerEvent } from 'react';
import type { FilmSettings, Leg, LngLat, Stop } from '../../core/types';
import { distanceKm, pathLengthKm } from '../geo';
import { editorSession, useEditor } from '../store';
import { Icon, IconButton, Tooltip } from '../ui';
import { PenIcon } from './drawing';
import { InlineText } from './InlineText';
import { MODE_OPTIONS, VEHICLE_OPTIONS, flagEmoji, formatDistance } from './labels';
import { MenuPicker } from './MenuPicker';
import { StopPhotos, photosFromFiles } from './StopPhotos';

const AUTO_SCROLL_EDGE = 48;
const AUTO_SCROLL_SPEED = 10;

interface StopRowProps {
  stop: Stop;
  index: number;
  selected: boolean;
  /** Photos picked for this stop are being read and stored. */
  addingPhotos: boolean;
  /** No stop can take photos while another one is. */
  photosBusy: boolean;
  onAddPhotos: (stopId: string) => void;
}

const StopRow = memo(function StopRow({ stop, index, selected, addingPhotos, photosBusy, onAddPhotos }: StopRowProps) {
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
      {addingPhotos ? (
        <span className="stop-row__busy">
          <span className="spinner" role="status" aria-label="사진을 넣는 중" />
        </span>
      ) : (
        <IconButton
          label="사진 추가"
          icon="photo"
          data-part="photos"
          disabled={photosBusy}
          onClick={(event) => {
            event.stopPropagation();
            onAddPhotos(stop.id);
          }}
        />
      )}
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
  /** This leg is the one being drawn on the map right now. */
  drawing: boolean;
  notice: string | undefined;
  units: FilmSettings['units'];
  from: LngLat;
  to: LngLat;
}

const LegRow = memo(function LegRow({ leg, index, selected, drawing, notice, units, from, to }: LegRowProps) {
  const kilometers = leg.geometry.length >= 2 ? pathLengthKm(leg.geometry) : distanceKm(from, to);
  const drawLabel = leg.drawn ? '다시 그리기' : '직접 그리기';
  return (
    <div
      className="leg-row"
      data-selected={selected || undefined}
      data-status={leg.status}
      data-drawn={leg.drawn || undefined}
      onClick={() => useEditor.getState().select({ kind: 'leg', index })}
    >
      <MenuPicker label="이동 수단" value={leg.mode} options={MODE_OPTIONS} onChange={(mode) => useEditor.getState().updateLeg(index, { mode })} />
      <MenuPicker
        label="지도에 보일 탈것"
        prefix="탈것"
        value={leg.vehicle}
        options={VEHICLE_OPTIONS}
        onChange={(vehicle) => useEditor.getState().updateLeg(index, { vehicle })}
      />
      <Tooltip content={drawLabel}>
        <button
          type="button"
          className="leg-row__draw"
          aria-label={drawLabel}
          aria-pressed={drawing}
          onClick={(event) => {
            event.stopPropagation();
            const state = useEditor.getState();
            if (drawing) state.cancelDrawing();
            else state.startDrawing(index);
          }}
        >
          <PenIcon size={14} />
        </button>
      </Tooltip>
      <span className="leg-row__distance">{formatDistance(kilometers, units)}</span>
      {leg.status === 'pending' ? (
        <span className="leg-row__status">
          <span className="spinner" role="status" aria-label="경로 찾는 중" />
        </span>
      ) : notice ? (
        <button
          type="button"
          className="leg-row__status leg-row__warning"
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
      {leg.drawn ? (
        <span className="leg-row__drawn">
          <span className="leg-row__badge" title="이동 수단을 바꾸면 그린 길 대신 경로를 다시 찾아요">
            <PenIcon size={12} />
            직접 그림
          </span>
        </span>
      ) : null}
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
  /** Height each item takes up in the list. Rows differ: a stop with photos is taller than one without. */
  slots: number[];
  /** How far the dragged item can travel up (negative) and down. */
  lowest: number;
  highest: number;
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
  const drawingLegId = useEditor((state) => state.drawingLegId);

  const listRef = useRef<HTMLOListElement>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const photoTarget = useRef<string | null>(null);
  const drag = useRef<DragSession | null>(null);
  const focusAfterMove = useRef<{ stopId: string; part: string } | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [addingPhotosTo, setAddingPhotosTo] = useState<string | null>(null);

  // React re-inserts a row that moved down, which drops focus; put it back on the same control.
  useLayoutEffect(() => {
    const target = focusAfterMove.current;
    if (!target) return;
    focusAfterMove.current = null;
    listRef.current?.querySelector<HTMLElement>(`[data-stop-id="${target.stopId}"] [data-part="${target.part}"]`)?.focus();
  }, [stops]);

  const pickPhotos = useCallback((stopId: string) => {
    photoTarget.current = stopId;
    photoInput.current?.click();
  }, []);

  if (!stops || !legs) return null;

  const addPhotoFiles = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    // Cleared so choosing the same files again still fires a change event.
    event.currentTarget.value = '';
    const stopId = photoTarget.current;
    if (!stopId || files.length === 0) return;
    const session = editorSession();
    setAddingPhotosTo(stopId);
    try {
      const added = await photosFromFiles(files);
      const state = useEditor.getState();
      // Reading takes a while: the stop may have moved in the list, or the film may be another one by now.
      const index = editorSession() === session ? (state.film?.stops.findIndex((stop) => stop.id === stopId) ?? -1) : -1;
      if (index < 0) return;
      await state.addStopPhotos(index, added);
      const skipped = files.length - added.length;
      if (skipped > 0) useEditor.setState({ error: added.length === 0 ? '사진을 읽지 못했어요. JPEG, PNG, WebP 파일을 써 주세요.' : `읽지 못한 사진 ${skipped}장은 빠졌어요` });
    } catch (error) {
      console.error('Could not add photos to the stop', error);
      if (editorSession() === session) useEditor.setState({ error: '사진을 넣지 못했어요' });
    } finally {
      setAddingPhotosTo(null);
    }
  };

  const positionDrag = (session: DragSession) => {
    const { slots, fromIndex, items } = session;
    const scrolled = session.scroller ? session.scroller.scrollTop - session.startScrollTop : 0;
    const offset = Math.min(session.highest, Math.max(session.lowest, session.clientY - session.startClientY + scrolled));
    items[fromIndex].style.transform = `translateY(${offset}px)`;
    // The dragged row takes a neighbour's place once its leading edge is past that neighbour's middle.
    let targetIndex = fromIndex;
    let passed = 0;
    if (offset > 0) {
      for (let index = fromIndex + 1; index < slots.length && offset > passed + slots[index] / 2; index++) {
        passed += slots[index];
        targetIndex = index;
      }
    } else {
      for (let index = fromIndex - 1; index >= 0 && -offset > passed + slots[index] / 2; index--) {
        passed += slots[index];
        targetIndex = index;
      }
    }
    if (targetIndex === session.targetIndex) return;
    session.targetIndex = targetIndex;
    for (let index = 0; index < items.length; index++) {
      if (index === fromIndex) continue;
      const shift = index > fromIndex && index <= targetIndex ? -slots[fromIndex] : index < fromIndex && index >= targetIndex ? slots[fromIndex] : 0;
      items[index].style.transform = shift ? `translateY(${shift}px)` : '';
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
    const slots = items.map((item) => item.offsetHeight);
    // Wherever a row lands it gets a leg row under it, except in the last place; counting one for the last row too
    // makes every slot the height the row has after the drop. The leg it gets there is a new, routed one.
    const legRow = list.querySelector<HTMLElement>('.leg-row:not([data-drawn])') ?? list.querySelector<HTMLElement>('.leg-row');
    slots[slots.length - 1] += legRow?.offsetHeight ?? 0;
    let lowest = 0;
    let highest = 0;
    for (let index = 0; index < slots.length; index++) {
      if (index < fromIndex) lowest -= slots[index];
      else if (index > fromIndex) highest += slots[index];
    }
    const session: DragSession = {
      pointerId: event.pointerId,
      handle,
      fromIndex,
      targetIndex: fromIndex,
      startClientY: event.clientY,
      clientY: event.clientY,
      startScrollTop: scroller?.scrollTop ?? 0,
      slots,
      lowest,
      highest,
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
                addingPhotos={addingPhotosTo === stop.id}
                photosBusy={addingPhotosTo !== null}
                onAddPhotos={pickPhotos}
              />
              {stop.photoIds.length > 0 ? <StopPhotos stopIndex={index} stopName={stop.name} photoIds={stop.photoIds} photos={photos} /> : null}
              {leg && nextStop ? (
                <LegRow
                  leg={leg}
                  index={index}
                  selected={selection?.kind === 'leg' && selection.index === index}
                  drawing={leg.id === drawingLegId}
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
      <input ref={photoInput} type="file" accept="image/*" multiple hidden onChange={addPhotoFiles} />
      <p className="visually-hidden" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}
