// OWNER: panels agent. 자막 tab: title card text, font, intro/outro cards, distance stats, per-stop captions.
import { memo, useEffect } from 'react';
import type { CSSProperties } from 'react';
import type { FilmSettings, FontId, Stop } from '../../core/types';
import { useEditor } from '../store';
import { ChoiceGrid, Field, Icon, Section, Segmented, TextInput, Toggle } from '../ui';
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
const CARD_KEYS = ['intro', 'outro', 'title'] as const;
const STATS_KEYS = ['showStats', 'units'] as const;

const UNIT_OPTIONS: { value: FilmSettings['units']; label: string }[] = [
  { value: 'km', label: 'km' },
  { value: 'mi', label: 'mi' },
];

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

function CardSection() {
  const settings = useSettings(CARD_KEYS);
  if (!settings) return null;
  const titleIsEmpty = settings.title.trim() === '';
  return (
    <Section title="카드">
      <Toggle
        label="인트로 카드"
        hint={settings.intro && titleIsEmpty ? '제목을 입력해야 인트로 카드가 나와요.' : '시작할 때 제목과 부제를 보여 줘요.'}
        checked={settings.intro}
        onChange={(intro) => setSettings({ intro })}
      />
      <Toggle label="아웃트로 카드" hint="끝날 때 여행을 요약해 보여 줘요." checked={settings.outro} onChange={(outro) => setSettings({ outro })} />
    </Section>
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
      <CaptionSection />
    </div>
  );
}
