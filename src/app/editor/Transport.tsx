import { memo, useImperativeHandle, useMemo, useRef, type Ref } from 'react';
import type { Timeline } from '../../core/timeline';
import { useMessages } from '../../i18n';
import { routeSearchLabel, useEditor } from '../store';
import { Icon, IconButton, Spinner } from '../ui';
import { formatClock } from './labels';
import { editorMessages } from './messages';

export interface TransportHandle {
  /** Moves the playhead without a React render; called from the animation loop. */
  setTime(time: number): void;
}

interface TransportProps {
  ref: Ref<TransportHandle>;
  timeline: Timeline | null;
  playing: boolean;
  previewing: boolean;
  onToggle: () => void;
  onSeek: (time: number) => void;
  onStop: () => void;
}

export const Transport = memo(function Transport({ ref, timeline, playing, previewing, onToggle, onSeek, onStop }: TransportProps) {
  const t = useMessages(editorMessages);
  const routeSearch = useEditor((state) => routeSearchLabel(state.film));
  const waitingToPlay = useEditor((state) => state.waitingToPlay);
  const duration = timeline?.duration ?? 0;
  const trackRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const clockRef = useRef<HTMLSpanElement>(null);
  const shownSecond = useRef(0);
  const durationRef = useRef(duration);
  durationRef.current = duration;

  useImperativeHandle(
    ref,
    () => ({
      setTime(time) {
        const total = durationRef.current;
        trackRef.current?.style.setProperty('--progress', String(total > 0 ? Math.min(1, time / total) : 0));
        if (inputRef.current) inputRef.current.value = String(time);
        const second = Math.floor(time);
        if (second === shownSecond.current) return;
        shownSecond.current = second;
        const clock = formatClock(second);
        if (clockRef.current) clockRef.current.textContent = clock;
        inputRef.current?.setAttribute('aria-valuetext', clock);
      },
    }),
    [],
  );

  const segments = useMemo(
    () =>
      timeline && timeline.duration > 0
        ? timeline.segments.map((segment, index) => (
            <span
              key={index}
              className="transport__segment"
              data-kind={segment.kind}
              style={{ left: `${(segment.start / timeline.duration) * 100}%`, width: `${((segment.end - segment.start) / timeline.duration) * 100}%` }}
            />
          ))
        : null,
    [timeline],
  );

  const disabled = duration <= 0;

  return (
    <div className="transport">
      {routeSearch && !playing ? (
        <button
          type="button"
          className="transport__wait"
          aria-pressed={waitingToPlay}
          title={waitingToPlay ? t.waitingToPlay : t.waitToPlay}
          disabled={disabled}
          onClick={onToggle}
        >
          {waitingToPlay ? <Icon name="play" size={14} /> : null}
          <Spinner size={14} />
          {routeSearch}
        </button>
      ) : (
        <IconButton className="transport__play" label={playing ? t.pause : t.play} icon={playing ? 'pause' : 'play'} disabled={disabled} onClick={onToggle} />
      )}
      <div className="transport__track" ref={trackRef} data-disabled={disabled || undefined}>
        <div className="transport__segments" aria-hidden="true">
          {segments}
        </div>
        <span className="transport__playhead" aria-hidden="true" />
        <input
          ref={inputRef}
          className="transport__range"
          type="range"
          aria-label={t.playbackPosition}
          min={0}
          max={duration}
          step={0.01}
          defaultValue={0}
          disabled={disabled}
          onChange={(event) => onSeek(Number(event.currentTarget.value))}
        />
      </div>
      <span className="transport__time">
        <span ref={clockRef}>0:00</span>
        <span className="transport__total"> / {formatClock(duration)}</span>
      </span>
      <button type="button" className="transport__exit" hidden={!previewing} onClick={onStop} title={t.backToEditing}>
        <Icon name="stop" size={14} />
        {t.edit}
      </button>
    </div>
  );
});
