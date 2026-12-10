// OWNER: panels agent. 자막 tab: title card text, font, intro/outro cards and their design, distance stats, logo watermark, per-stop captions.
import { memo, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { canonicalViewport, uid } from '../../core/defaults';
import type { FrameState, Timeline } from '../../core/timeline';
import type { CardDesign, Corner, FilmSettings, FontId, PhotoRecord, Stop } from '../../core/types';
import { photoDateRange } from '../../render/dateRange';
import { drawOverlay } from '../../render/overlay';
import { makeThumb } from '../../services/importers';
import { deletePhotos, getPhoto, savePhotos } from '../../storage/db';
import { useEditor } from '../store';
import { Button, ChoiceGrid, Field, Icon, IconButton, Notice, Section, Segmented, Slider, TextInput, Toggle } from '../ui';
import { NoFilm, PanelEmpty } from './PanelEmpty';
import { setSettings, updateStop, useSettings } from './editorState';
import './panels.css';

interface FontOption {
  value: FontId;
  label: string;
  /** CSS family registered by the fontsource package. */
  family: string;
  note: string;
  /** Registers the @font-face rules; the browser then fetches only the unicode subsets actually drawn. */
  load: () => Promise<unknown>;
}

const FONT_OPTIONS: FontOption[] = [
  { value: 'Inter', label: 'Inter', family: "'Inter Variable'", note: '산세리프', load: () => import('@fontsource-variable/inter') },
  { value: 'Space Grotesk', label: 'Space Grotesk', family: "'Space Grotesk Variable'", note: '지오메트릭', load: () => import('@fontsource-variable/space-grotesk') },
  { value: 'Fraunces', label: 'Fraunces', family: "'Fraunces Variable'", note: '세리프', load: () => import('@fontsource-variable/fraunces') },
  { value: 'JetBrains Mono', label: 'JetBrains Mono', family: "'JetBrains Mono Variable'", note: '고정폭', load: () => import('@fontsource-variable/jetbrains-mono') },
  { value: 'Noto Sans KR', label: 'Noto Sans KR', family: "'Noto Sans KR Variable'", note: '한글 본고딕', load: () => import('@fontsource-variable/noto-sans-kr') },
];

const TEXT_KEYS = ['title', 'subtitle'] as const;
const FONT_KEYS = ['font'] as const;
const CARD_KEYS = ['intro', 'outro', 'title', 'cardDesign'] as const;
/** Everything a card thumbnail shows; a change to any of them repaints the three thumbnails. */
const CARD_PREVIEW_KEYS = ['title', 'subtitle', 'font', 'aspect', 'lineColor', 'lineStyle'] as const;
const STATS_KEYS = ['showStats', 'units', 'statsCorner'] as const;
const LOGO_KEYS = ['logoId', 'logoCorner', 'logoSize', 'showStats', 'statsCorner'] as const;

const UNIT_OPTIONS: { value: FilmSettings['units']; label: string }[] = [
  { value: 'km', label: 'km' },
  { value: 'mi', label: 'mi' },
];

const CARD_DESIGN_OPTIONS: { value: CardDesign; label: string }[] = [
  { value: 'minimal', label: '미니멀' },
  { value: 'bold', label: '볼드' },
  { value: 'postcard', label: '엽서' },
];

const CORNER_OPTIONS: { value: Corner; label: string }[] = [
  { value: 'top-left', label: '왼쪽 위' },
  { value: 'top-right', label: '오른쪽 위' },
  { value: 'bottom-left', label: '왼쪽 아래' },
  { value: 'bottom-right', label: '오른쪽 아래' },
];

/** Long side of a thumbnail canvas in device pixels; CSS scales it to the picker's column. */
const CARD_PREVIEW_LONG_SIDE = 264;
/** Thumbnails lay the card out for a frame this short (the film uses 540), so the type stays readable at thumbnail size. */
const CARD_PREVIEW_SHORT_SIDE = 340;
const CARD_PREVIEW_TIMELINE: Timeline = { duration: 0, segments: [], legLengths: [], totalDistance: 0 };
const CARD_PREVIEW_FRAME: FrameState = {
  t: 0, camera: { center: [0, 0], zoom: 1, bearing: 0, pitch: 0 }, legProgress: [], vehicle: null,
  reachedStops: 0, activeStop: null, distanceSoFar: 0, intro: 1, outro: 0,
};
const NO_BITMAPS = new Map<string, ImageBitmap>();

/** Logos are drawn small; storing more than this only costs space. */
const LOGO_MAX_PIXELS = 1024;
const LOGO_SIZE_RANGE = { min: 5, max: 30 };

function TextSection() {
  const settings = useSettings(TEXT_KEYS);
  if (!settings) return null;
  return (
    <Section title="제목과 부제">
      <Field label="제목">
        <TextInput label="제목" value={settings.title} placeholder="예: 일본 종단 여행" maxLength={80} onChange={(title) => setSettings({ title })} />
      </Field>
      <Field label="부제">
        <TextInput label="부제" value={settings.subtitle} placeholder="예: 2026년 봄" maxLength={120} onChange={(subtitle) => setSettings({ subtitle })} />
      </Field>
    </Section>
  );
}

function FontSection() {
  const settings = useSettings(FONT_KEYS);

  useEffect(() => {
    // Every option previews its own face, so all five stylesheets are needed as soon as the picker is on screen.
    for (const option of FONT_OPTIONS) {
      option.load().catch((error: unknown) => console.warn(`Font stylesheet failed to load: ${option.label}`, error));
    }
  }, []);

  if (!settings) return null;
  return (
    <Section title="글꼴">
      <ChoiceGrid
        className="font-list"
        label="글꼴"
        columns={1}
        value={settings.font}
        options={FONT_OPTIONS}
        onChange={(font) => setSettings({ font })}
        renderOption={(option, selected) => (
          <span className="font-option">
            <span className="font-option__name" style={{ '--font-preview': option.family } as CSSProperties}>
              {option.label}
            </span>
            <span className="font-option__note">{option.note}</span>
            <span className="font-option__check">{selected ? <Icon name="check" size={14} /> : null}</span>
          </span>
        )}
      />
    </Section>
  );
}

/** A stand-in map for the thumbnails: sea, two land shapes and the route colour, so the card's scrim has something to dim. */
function paintPreviewBackdrop(context: CanvasRenderingContext2D, width: number, height: number, lineColor: string): void {
  context.fillStyle = '#8fc4de';
  context.fillRect(0, 0, width, height);
  context.fillStyle = '#d3e2bd';
  context.beginPath();
  context.ellipse(width * 0.22, height * 0.3, width * 0.34, height * 0.3, -0.4, 0, Math.PI * 2);
  context.ellipse(width * 0.82, height * 0.78, width * 0.36, height * 0.34, 0.5, 0, Math.PI * 2);
  context.fill();
  context.strokeStyle = lineColor;
  context.lineWidth = Math.max(1.5, width / 110);
  context.lineCap = 'round';
  context.beginPath();
  context.moveTo(width * 0.14, height * 0.4);
  context.quadraticCurveTo(width * 0.5, height * 0.02, width * 0.86, height * 0.7);
  context.stroke();
}

/** The film's own intro card in one design, drawn by the same overlay code as the preview and the export. */
const CardDesignThumb = memo(function CardDesignThumb({ design }: { design: CardDesign }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const preview = useSettings(CARD_PREVIEW_KEYS);
  const filmName = useEditor((state) => state.film?.name);
  const stops = useEditor((state) => state.film?.stops);
  const photos = useEditor((state) => state.photos);
  const [fontsLoaded, setFontsLoaded] = useState(0);
  const aspect = preview?.aspect ?? '16:9';
  const viewport = canonicalViewport(aspect);
  const pixelsPerUnit = CARD_PREVIEW_LONG_SIDE / Math.max(viewport.width, viewport.height);
  const width = Math.round(viewport.width * pixelsPerUnit);
  const height = Math.round(viewport.height * pixelsPerUnit);

  useEffect(() => {
    // Card text is measured with the web font; a face that arrives later changes the layout.
    const repaint = () => setFontsLoaded((count) => count + 1);
    document.fonts.addEventListener('loadingdone', repaint);
    return () => document.fonts.removeEventListener('loadingdone', repaint);
  }, []);

  useEffect(() => {
    const film = useEditor.getState().film;
    const context = canvasRef.current?.getContext('2d');
    if (!film || !context || !preview) return;
    paintPreviewBackdrop(context, width, height, preview.lineColor);
    try {
      drawOverlay(context, {
        film: { ...film, settings: { ...film.settings, cardDesign: design, title: film.settings.title || film.name || '여행 제목' } },
        timeline: CARD_PREVIEW_TIMELINE,
        frame: CARD_PREVIEW_FRAME,
        width,
        height,
        scale: Math.min(width, height) / CARD_PREVIEW_SHORT_SIDE,
        photos: NO_BITMAPS,
        dateRange: photoDateRange(film.stops, (photoId) => photos[photoId]?.takenAt),
        cardsOnly: true,
      });
    } catch (error) {
      console.warn(`Card design thumbnail could not be drawn: ${design}`, error);
    }
  }, [design, preview, filmName, stops, photos, fontsLoaded, width, height]);

  return <canvas ref={canvasRef} width={width} height={height} aria-hidden="true" />;
});

function CardSection() {
  const settings = useSettings(CARD_KEYS);
  if (!settings) return null;
  const titleIsEmpty = settings.title.trim() === '';
  const cardsAreOff = !settings.intro && !settings.outro;
  return (
    <Section title="카드">
      <Toggle
        label="인트로 카드"
        hint={settings.intro && titleIsEmpty ? '제목을 입력해야 인트로 카드가 나와요.' : '시작할 때 제목과 부제를 보여 줘요.'}
        checked={settings.intro}
        onChange={(intro) => setSettings({ intro })}
      />
      <Toggle label="아웃트로 카드" hint="끝날 때 여행을 요약해 보여 줘요." checked={settings.outro} onChange={(outro) => setSettings({ outro })} />
      <div className="card-designs" inert={cardsAreOff} data-disabled={cardsAreOff || undefined}>
        <ChoiceGrid
          label="카드 디자인"
          columns={3}
          value={settings.cardDesign}
          options={CARD_DESIGN_OPTIONS}
          onChange={(cardDesign) => setSettings({ cardDesign })}
          renderOption={(option, selected) => (
            <span className="card-design">
              <span className="card-design__thumb">
                <CardDesignThumb design={option.value} />
                {selected ? (
                  <span className="style-card__check">
                    <Icon name="check" size={12} />
                  </span>
                ) : null}
              </span>
              <span className="card-design__label">{option.label}</span>
            </span>
          )}
        />
      </div>
      <p className="panel-hint">{cardsAreOff ? '카드를 켜면 디자인을 고를 수 있어요.' : '인트로와 아웃트로에 같은 디자인이 쓰여요.'}</p>
    </Section>
  );
}

/** Four corners of the frame as one radio group shaped like the frame itself. */
function CornerPicker({ label, value, disabled = false, onChange }: { label: string; value: Corner; disabled?: boolean; onChange: (corner: Corner) => void }) {
  const selected = CORNER_OPTIONS.find((option) => option.value === value);
  return (
    <div className="corner-field" inert={disabled} data-disabled={disabled || undefined}>
      <ChoiceGrid
        className="corner-picker"
        label={label}
        columns={2}
        value={value}
        options={CORNER_OPTIONS}
        onChange={onChange}
        renderOption={(option) => <span className="corner-picker__cell" data-corner={option.value} />}
      />
      <span className="corner-field__value">{selected?.label}</span>
    </div>
  );
}

function StatsSection() {
  const settings = useSettings(STATS_KEYS);
  if (!settings) return null;
  return (
    <Section title="통계">
      <Toggle label="이동 거리 표시" hint="지금까지 이동한 거리를 화면에 보여 줘요." checked={settings.showStats} onChange={(showStats) => setSettings({ showStats })} />
      <Field label="단위" layout="row">
        <Segmented label="거리 단위" value={settings.units} options={UNIT_OPTIONS} disabled={!settings.showStats} onChange={(units) => setSettings({ units })} />
      </Field>
      <Field label="위치" layout="row" hint="지점 자막은 비어 있는 아래쪽 모서리로 옮겨 가요.">
        <CornerPicker label="통계 위치" value={settings.statsCorner} disabled={!settings.showStats} onChange={(statsCorner) => setSettings({ statsCorner })} />
      </Field>
    </Section>
  );
}

type LogoPreview = { logoId: string; url: string; name: string } | { logoId: string; missing: true };

/** Object URL of the stored logo, for the panel's own preview. */
function useLogoPreview(logoId: string | null): LogoPreview | null {
  const [preview, setPreview] = useState<LogoPreview | null>(null);
  useEffect(() => {
    if (logoId === null) return;
    let current = true;
    let url: string | null = null;
    getPhoto(logoId).then(
      (record) => {
        if (!current) return;
        if (!record) {
          setPreview({ logoId, missing: true });
          return;
        }
        url = URL.createObjectURL(record.thumb);
        setPreview({ logoId, url, name: record.name });
      },
      (error: unknown) => {
        console.warn('The logo could not be read from storage.', error);
        if (current) setPreview({ logoId, missing: true });
      },
    );
    return () => {
      current = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [logoId]);
  return preview && preview.logoId === logoId ? preview : null;
}

function LogoSection() {
  const settings = useSettings(LOGO_KEYS);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachAttemptRef = useRef(0);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const preview = useLogoPreview(settings?.logoId ?? null);
  if (!settings) return null;

  const attachFile = async (file: File) => {
    // The film open when the upload started is the only one that may receive the logo.
    const filmId = useEditor.getState().film?.id;
    if (!filmId) return;
    const attempt = ++attachAttemptRef.current;
    setBusy(true);
    setErrorMessage(null);
    let failure: string | null = null;
    try {
      const { thumb, width, height } = await makeThumb(file, LOGO_MAX_PIXELS);
      const stored = Math.min(1, LOGO_MAX_PIXELS / Math.max(width, height));
      const record: PhotoRecord = { id: uid(), blob: thumb, thumb, width: Math.round(width * stored), height: Math.round(height * stored), name: file.name };
      try {
        await savePhotos([record]);
        if (attempt === attachAttemptRef.current && useEditor.getState().film?.id === filmId) setSettings({ logoId: record.id });
        else await deletePhotos([record.id]);
      } catch (error) {
        console.error('Saving the logo failed', error);
        failure = '로고를 저장하지 못했어요. 브라우저 저장 공간을 확인한 뒤 다시 시도해 주세요.';
      }
    } catch {
      failure = '이미지로 읽을 수 없는 파일이에요. PNG, JPG, WebP 파일을 골라 주세요.';
    }
    if (attempt !== attachAttemptRef.current) return;
    setErrorMessage(failure);
    setBusy(false);
  };

  const missing = preview !== null && 'missing' in preview;
  const sharesStatsCorner = settings.showStats && settings.logoCorner === settings.statsCorner;
  return (
    <Section title="로고">
      <input
        ref={fileInputRef}
        hidden
        type="file"
        accept="image/*"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void attachFile(file);
        }}
      />
      {settings.logoId === null ? (
        <>
          <Button icon="upload" block loading={busy} onClick={() => fileInputRef.current?.click()}>
            로고 올리기
          </Button>
          {errorMessage ? null : <p className="panel-hint">영상 모서리에 워터마크로 들어가요. 배경이 투명한 PNG가 잘 어울려요.</p>}
        </>
      ) : (
        <>
          <div className="logo-track">
            <span className="logo-track__thumb">{preview && 'url' in preview ? <img src={preview.url} alt="" /> : <Icon name="photo" size={16} />}</span>
            <span className="logo-track__name">{preview && 'name' in preview ? preview.name : '로고'}</span>
            <IconButton icon="upload" label="다른 이미지로 바꾸기" size="sm" disabled={busy} onClick={() => fileInputRef.current?.click()} />
            <IconButton icon="trash" label="로고 빼기" size="sm" disabled={busy} onClick={() => setSettings({ logoId: null })} />
          </div>
          {missing ? <Notice tone="warning">로고 이미지를 찾을 수 없어요. 다시 올려 주세요.</Notice> : null}
          <Field label="위치" layout="row" hint={sharesStatsCorner ? '통계와 같은 모서리라 바로 옆에 놓여요.' : undefined}>
            <CornerPicker label="로고 위치" value={settings.logoCorner} onChange={(logoCorner) => setSettings({ logoCorner })} />
          </Field>
          <Field label="크기" layout="row">
            <Slider
              label="로고 크기"
              value={Math.round(settings.logoSize * 100)}
              min={LOGO_SIZE_RANGE.min}
              max={LOGO_SIZE_RANGE.max}
              step={1}
              format={(percent) => `${percent}%`}
              onChange={(percent) => setSettings({ logoSize: percent / 100 })}
            />
          </Field>
        </>
      )}
      {errorMessage ? <Notice tone="danger">{errorMessage}</Notice> : null}
    </Section>
  );
}

const CaptionRow = memo(function CaptionRow({ stop, index }: { stop: Stop; index: number }) {
  const name = stop.name || `지점 ${index + 1}`;
  return (
    <div className="caption-row">
      <span className="caption-row__badge" aria-hidden="true">
        {index + 1}
      </span>
      <Field label={name}>
        <TextInput label={`${name} 자막`} value={stop.caption ?? ''} placeholder="자막 없음" maxLength={120} onChange={(caption) => updateStop(index, { caption })} />
      </Field>
    </div>
  );
});

function CaptionSection() {
  const stops = useEditor((state) => state.film?.stops);
  if (!stops) return null;
  if (stops.length === 0) {
    return (
      <PanelEmpty icon="pin" title="아직 지점이 없어요" offerRouteTab>
        경로에 지점을 추가하면 지점마다 자막을 달 수 있어요.
      </PanelEmpty>
    );
  }
  return (
    <Section title="지점 자막">
      <p className="panel-hint">해당 지점에 머무는 동안 화면에 나와요.</p>
      <div className="caption-list">
        {stops.map((stop, index) => (
          <CaptionRow key={stop.id} stop={stop} index={index} />
        ))}
      </div>
    </Section>
  );
}

export function TitlesPanel() {
  const filmIsOpen = useEditor((state) => state.film !== null);
  if (!filmIsOpen) return <NoFilm />;
  return (
    <div className="panel">
      <TextSection />
      <FontSection />
      <CardSection />
      <StatsSection />
      <LogoSection />
      <CaptionSection />
    </div>
  );
}
