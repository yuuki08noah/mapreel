// OWNER: panels agent. 타이밍 tab: global pace, total length, and per-stop / per-leg timing in travel order.
import { Fragment, memo, useDeferredValue, useMemo } from 'react';
import { canonicalViewport } from '../../core/defaults';
import { buildTimeline, frameAt } from '../../core/timeline';
import type { Film, Leg, Stop, TravelMode } from '../../core/types';
import { useEditor } from '../store';
import { Field, Icon, Section, Segmented, Slider, type IconName } from '../ui';
import { NoFilm, PanelEmpty } from './PanelEmpty';
import { select, setSettings, updateLeg, updateStop, useSettings } from './editorState';
import { formatClock } from './format';
import './panels.css';

interface TimingSummary {
  /** Seconds of the whole film, including intro and outro. */
  duration: number;
  /** Per stop: hold seconds at pace 1 and the camera zoom while holding (automatic or user-set). */
  stopPause: number[];
  stopZoom: number[];
  /** Per leg: move seconds at pace 1 and the camera zoom mid-move. */
  legDuration: number[];
  legZoom: number[];
}

/** Rounded so float noise from the pace division does not re-render every row on each edit. */
function roundToHundredths(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Reads what the timeline engine actually plays, so automatic values can be shown instead of a bare "자동". */
function summarizeTiming(film: Film): TimingSummary | null {
  try {
    const viewport = canonicalViewport(film.settings.aspect);
    const timeline = buildTimeline(film, viewport);
    const pace = film.settings.pace;
    const summary: TimingSummary = { duration: timeline.duration, stopPause: [], stopZoom: [], legDuration: [], legZoom: [] };
    for (const segment of timeline.segments) {
      const midpoint = (segment.start + segment.end) / 2;
      if (segment.kind === 'hold' && segment.stopIndex !== undefined) {
        summary.stopPause[segment.stopIndex] = roundToHundredths((segment.end - segment.start) * pace);
        summary.stopZoom[segment.stopIndex] = roundToHundredths(frameAt(film, timeline, viewport, midpoint).camera.zoom);
      } else if (segment.kind === 'move' && segment.legIndex !== undefined) {
        summary.legDuration[segment.legIndex] = roundToHundredths((segment.end - segment.start) * pace);
        summary.legZoom[segment.legIndex] = roundToHundredths(frameAt(film, timeline, viewport, midpoint).camera.zoom);
      }
    }
    return summary;
  } catch {
    return null;
  }
}

const formatSeconds = (seconds: number) => `${seconds.toFixed(1)}초`;
const formatZoom = (zoom: number) => zoom.toFixed(1);
const formatPace = (pace: number) => `${pace.toFixed(2)}×`;

const PAUSE_RANGE = { min: 0, max: 10, step: 0.5, fallback: 1.5 };
const LEG_DURATION_RANGE = { min: 1, max: 20, step: 0.5, fallback: 4 };
const ZOOM_RANGE = { min: 1, max: 16, step: 0.5, fallback: 6 };

interface AutoParamProps {
  /** Short visible label. */
  label: string;
  /** Full accessible name, e.g. '서울 멈춤 시간'. */
  name: string;
  /** null = automatic. */
  value: number | null;
  /** What the timeline currently plays for this parameter; undefined while unknown. */
  playedValue: number | undefined;
  range: { min: number; max: number; step: number; fallback: number };
  format: (value: number) => string;
  onChange: (value: number | null) => void;
}

/** One number that is automatic until the user drags it; the 자동 chip hands control back to the timeline. */
function AutoParam({ label, name, value, playedValue, range, format, onChange }: AutoParamProps) {
  const isAutomatic = value === null;
  const shownValue = Math.max(range.min, Math.min(value ?? playedValue ?? range.fallback, range.max));
  return (
    <div className="timing-param">
      <span className="timing-param__label">{label}</span>
      <Slider label={name} value={shownValue} min={range.min} max={range.max} step={range.step} format={format} muted={isAutomatic} onChange={onChange} />
      <button
        type="button"
        className="timing-param__auto"
        aria-pressed={isAutomatic}
        aria-label={`${name} 자동`}
        onClick={() => onChange(isAutomatic ? Math.round(shownValue / range.step) * range.step : null)}
      >
        자동
      </button>
    </div>
  );
}

interface StopRowProps {
  stop: Stop;
  index: number;
  selected: boolean;
  playedPause: number | undefined;
  playedZoom: number | undefined;
}

const StopRow = memo(function StopRow({ stop, index, selected, playedPause, playedZoom }: StopRowProps) {
  const name = stop.name || `지점 ${index + 1}`;
  const pause = stop.pause ?? playedPause;
  return (
    <div className="timing-row" role="listitem" data-selected={selected || undefined}>
      <button type="button" className="timing-row__head" aria-expanded={selected} onClick={() => select(selected ? null : { kind: 'stop', index })}>
        <span className="timing-row__badge">{index + 1}</span>
        <span className="timing-row__name">{name}</span>
        <span className="timing-row__summary">
          {stop.pause === null ? '자동' : null}
          {pause === undefined ? null : <span className="timing-row__value">{formatSeconds(pause)}</span>}
        </span>
        <Icon name="chevron" size={14} className="timing-row__chevron" />
      </button>
      {selected ? (
        <div className="timing-row__body">
          <AutoParam label="멈춤" name={`${name} 멈춤 시간`} value={stop.pause} playedValue={playedPause} range={PAUSE_RANGE} format={formatSeconds} onChange={(pause) => updateStop(index, { pause })} />
          <AutoParam label="줌" name={`${name} 줌`} value={stop.zoom} playedValue={playedZoom} range={ZOOM_RANGE} format={formatZoom} onChange={(zoom) => updateStop(index, { zoom })} />
        </div>
      ) : null}
    </div>
  );
});

const MODE_ICON: Record<TravelMode, IconName> = { flight: 'plane', drive: 'car', bike: 'bike', walk: 'walk', train: 'train', sea: 'boat', line: 'line' };
const CAMERA_OPTIONS: { value: Leg['camera']; label: string }[] = [
  { value: 'auto', label: '자동' },
  { value: 'follow', label: '따라가기' },
  { value: 'overview', label: '전체보기' },
];

interface LegRowProps {
  leg: Leg;
  index: number;
  fromName: string;
  toName: string;
  selected: boolean;
  playedDuration: number | undefined;
  playedZoom: number | undefined;
}

const LegRow = memo(function LegRow({ leg, index, fromName, toName, selected, playedDuration, playedZoom }: LegRowProps) {
  const name = `${fromName} → ${toName}`;
  const duration = leg.duration ?? playedDuration;
  return (
    <div className="timing-row timing-row--leg" role="listitem" data-selected={selected || undefined}>
      <button type="button" className="timing-row__head" aria-expanded={selected} onClick={() => select(selected ? null : { kind: 'leg', index })}>
        <span className="timing-row__mode">
          <Icon name={MODE_ICON[leg.mode]} size={14} />
        </span>
        <span className="timing-row__name">{name}</span>
        <span className="timing-row__summary">
          {leg.duration === null ? '자동' : null}
          {duration === undefined ? null : <span className="timing-row__value">{formatSeconds(duration)}</span>}
        </span>
        <Icon name="chevron" size={14} className="timing-row__chevron" />
      </button>
      {selected ? (
        <div className="timing-row__body">
          <AutoParam label="시간" name={`${name} 이동 시간`} value={leg.duration} playedValue={playedDuration} range={LEG_DURATION_RANGE} format={formatSeconds} onChange={(duration) => updateLeg(index, { duration })} />
          <AutoParam label="줌" name={`${name} 줌`} value={leg.zoom} playedValue={playedZoom} range={ZOOM_RANGE} format={formatZoom} onChange={(zoom) => updateLeg(index, { zoom })} />
          <div className="timing-param timing-param--wide">
            <span className="timing-param__label">카메라</span>
            <Segmented size="sm" label={`${name} 카메라`} value={leg.camera} options={CAMERA_OPTIONS} onChange={(camera) => updateLeg(index, { camera })} />
          </div>
        </div>
      ) : null}
    </div>
  );
});

const PACE_KEYS = ['pace'] as const;

function PaceSection({ duration }: { duration: number | null }) {
  const settings = useSettings(PACE_KEYS);
  if (!settings) return null;
  return (
    <Section title="속도">
      <div className="timing-total">
        <span className="timing-total__label">총 길이</span>
        <output className="timing-total__value">{duration === null ? '—' : formatClock(duration)}</output>
      </div>
      <Field label="재생 속도" hint="지점·구간 시간은 1× 기준이에요.">
        <div className="timing-pace">
          <Slider label="재생 속도" value={settings.pace} min={0.5} max={2} step={0.05} format={formatPace} onChange={(pace) => setSettings({ pace })} />
          <div className="timing-pace__ends" aria-hidden="true">
            <span>느리게</span>
            <span>빠르게</span>
          </div>
        </div>
      </Field>
    </Section>
  );
}

export function TimingPanel() {
  const film = useEditor((state) => state.film);
  const selection = useEditor((state) => state.selection);
  // The readouts may lag a frame behind the sliders; building the timeline must never block a drag.
  const deferredFilm = useDeferredValue(film);
  const summary = useMemo(() => (deferredFilm ? summarizeTiming(deferredFilm) : null), [deferredFilm]);
  if (!film) return <NoFilm />;

  const selectedStop = selection?.kind === 'stop' ? selection.index : -1;
  const selectedLeg = selection?.kind === 'leg' ? selection.index : -1;
  return (
    <div className="panel">
      <PaceSection duration={summary ? summary.duration : null} />
      {film.stops.length === 0 ? (
        <PanelEmpty icon="clock" title="아직 지점이 없어요" offerRouteTab>
          경로에 지점을 추가하면 지점마다 멈추는 시간과 줌을 정할 수 있어요.
        </PanelEmpty>
      ) : (
        <Section title="지점과 구간">
          <div className="timing-list" role="list">
            {film.stops.map((stop, index) => {
              const leg = film.legs[index];
              const nextStop = film.stops[index + 1];
              return (
                <Fragment key={stop.id}>
                  <StopRow stop={stop} index={index} selected={index === selectedStop} playedPause={summary?.stopPause[index]} playedZoom={summary?.stopZoom[index]} />
                  {leg && nextStop ? (
                    <LegRow
                      leg={leg}
                      index={index}
                      fromName={stop.name || `지점 ${index + 1}`}
                      toName={nextStop.name || `지점 ${index + 2}`}
                      selected={index === selectedLeg}
                      playedDuration={summary?.legDuration[index]}
                      playedZoom={summary?.legZoom[index]}
                    />
                  ) : null}
                </Fragment>
              );
            })}
          </div>
        </Section>
      )}
    </div>
  );
}
