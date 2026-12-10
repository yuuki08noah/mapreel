// OWNER: panels agent. 스타일 tab: map style, colour themes, map options, route line, visited-country fill.
import type { CSSProperties } from 'react';
import type { FilmSettings, LabelLanguage, MapStyleId } from '../../core/types';
import { MAP_STYLES } from '../../map/scene';
import { useEditor } from '../store';
import { ChoiceGrid, ColorInput, Field, Icon, Section, Segmented, Slider, Toggle } from '../ui';
import { NoFilm } from './PanelEmpty';
import { setSettings, useSettings } from './editorState';
import './panels.css';

interface MapStyleOption {
  value: MapStyleId;
  label: string;
  swatch: string;
  remote: boolean;
  /** Picks which way the thumbnail's land shape is shaded so it stays visible on the swatch. */
  dark: boolean;
}

/** Used only if the map module publishes no MAP_STYLES. */
const FALLBACK_MAP_STYLES: { id: MapStyleId; label: string; remote: boolean; swatch: string }[] = [
  { id: 'classic', label: '기본', remote: false, swatch: '#9fd0ee' },
  { id: 'light', label: '밝게', remote: true, swatch: '#e8e9e6' },
  { id: 'dark', label: '어둡게', remote: true, swatch: '#1d1f24' },
  { id: 'liberty', label: '상세', remote: true, swatch: '#f3dfa8' },
  { id: 'satellite', label: '위성', remote: true, swatch: '#2f5d46' },
  { id: 'outdoor', label: '지형', remote: true, swatch: '#b9d8a0' },
];

function isDarkHexColor(color: string): boolean {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!match) return false;
  const luminance = 0.2126 * parseInt(match[1], 16) + 0.7152 * parseInt(match[2], 16) + 0.0722 * parseInt(match[3], 16);
  return luminance < 110;
}

const MAP_STYLE_OPTIONS: MapStyleOption[] = (MAP_STYLES.length > 0 ? MAP_STYLES : FALLBACK_MAP_STYLES).map((style) => ({
  value: style.id,
  label: style.label,
  swatch: style.swatch,
  remote: style.remote,
  dark: isDarkHexColor(style.swatch),
}));

interface ColorTheme {
  id: string;
  name: string;
  style: MapStyleId;
  lineColor: string;
  pointColor: string;
  countryFillColor: string;
}

const COLOR_THEMES: ColorTheme[] = [
  { id: 'coral', name: '코랄', style: 'classic', lineColor: '#ff5a36', pointColor: '#ffffff', countryFillColor: '#ffb347' },
  { id: 'midnight', name: '한밤', style: 'dark', lineColor: '#5ad1ff', pointColor: '#eaf8ff', countryFillColor: '#27507a' },
  { id: 'paper', name: '종이', style: 'light', lineColor: '#1f2937', pointColor: '#ffffff', countryFillColor: '#d6d3c9' },
  { id: 'forest', name: '숲', style: 'outdoor', lineColor: '#e4572e', pointColor: '#fff8e7', countryFillColor: '#7fb069' },
  { id: 'sunset', name: '노을', style: 'liberty', lineColor: '#ef476f', pointColor: '#fff1d6', countryFillColor: '#ffd166' },
  { id: 'aurora', name: '오로라', style: 'satellite', lineColor: '#7cffb2', pointColor: '#ffffff', countryFillColor: '#3ddc97' },
];

const MAP_STYLE_KEYS = ['style', 'lineColor', 'lineStyle', 'pointColor'] as const;
const THEME_KEYS = ['style', 'lineColor', 'pointColor', 'countryFillColor'] as const;
const MAP_OPTION_KEYS = ['projection', 'terrain3d', 'tiltShift', 'showLabels', 'labelLanguage'] as const;
const ROUTE_KEYS = ['lineColor', 'lineWidth', 'lineStyle', 'pointColor'] as const;
const COUNTRY_KEYS = ['countryFill', 'countryFillColor', 'style'] as const;

/** The map draws the visited-country layer on these styles only (see FilmSettings.countryFill). */
const COUNTRY_FILL_STYLES: readonly MapStyleId[] = ['classic', 'light', 'dark'];

const PROJECTION_OPTIONS: { value: FilmSettings['projection']; label: string }[] = [
  { value: 'globe', label: '지구본' },
  { value: 'mercator', label: '평면' },
];
const LINE_STYLE_OPTIONS: { value: FilmSettings['lineStyle']; label: string }[] = [
  { value: 'solid', label: '실선' },
  { value: 'dashed', label: '점선' },
];
const LABEL_LANGUAGE_OPTIONS: { value: LabelLanguage; label: string }[] = [
  { value: 'ko', label: '한국어' },
  { value: 'en', label: 'English' },
  { value: 'local', label: '현지어' },
];

function MapStyleSection() {
  const settings = useSettings(MAP_STYLE_KEYS);
  if (!settings) return null;
  const selectedOption = MAP_STYLE_OPTIONS.find((option) => option.value === settings.style);
  const previewColors = { '--style-line': settings.lineColor, '--style-point': settings.pointColor } as CSSProperties;
  return (
    <Section title="지도 스타일">
      <div style={previewColors} data-line-style={settings.lineStyle}>
        <ChoiceGrid
          label="지도 스타일"
          value={settings.style}
          options={MAP_STYLE_OPTIONS}
          columns={3}
          onChange={(style) => setSettings({ style })}
          renderOption={(option, selected) => (
            <span className="style-card" data-tone={option.dark ? 'dark' : 'light'} style={{ '--style-swatch': option.swatch } as CSSProperties}>
              <span className="style-card__thumb">
                <svg viewBox="0 0 64 40" preserveAspectRatio="none" aria-hidden="true" focusable="false">
                  <path className="style-card__land" d="M-2 31C9 19 21 35 33 25S55 9 66 17V42H-2Z" />
                  <path className="style-card__route" d="M12 28C22 8 40 30 52 12" />
                  <circle className="style-card__point" cx="12" cy="28" r="2.6" />
                  <circle className="style-card__point" cx="52" cy="12" r="2.6" />
                </svg>
                {selected ? (
                  <span className="style-card__check">
                    <Icon name="check" size={12} />
                  </span>
                ) : null}
              </span>
              <span className="style-card__label">{option.label}</span>
            </span>
          )}
        />
      </div>
      <p className="panel-hint">{selectedOption?.remote ? '이 스타일은 지도 타일을 인터넷에서 불러와요.' : '이 스타일은 인터넷 없이도 그려져요.'}</p>
    </Section>
  );
}

function ThemeSection() {
  const settings = useSettings(THEME_KEYS);
  if (!settings) return null;
  return (
    <Section title="색 테마">
      <div className="theme-grid">
        {COLOR_THEMES.map((theme) => {
          const styleAvailable = MAP_STYLE_OPTIONS.some((option) => option.value === theme.style);
          const applied =
            settings.lineColor === theme.lineColor &&
            settings.pointColor === theme.pointColor &&
            settings.countryFillColor === theme.countryFillColor &&
            (!styleAvailable || settings.style === theme.style);
          return (
            <button
              key={theme.id}
              type="button"
              className="theme-chip"
              aria-pressed={applied}
              onClick={() =>
                setSettings({
                  style: styleAvailable ? theme.style : settings.style,
                  lineColor: theme.lineColor,
                  pointColor: theme.pointColor,
                  countryFillColor: theme.countryFillColor,
                })
              }
            >
              <span className="theme-chip__dots" aria-hidden="true">
                <span style={{ '--theme-dot': theme.lineColor } as CSSProperties} />
                <span style={{ '--theme-dot': theme.countryFillColor } as CSSProperties} />
                <span style={{ '--theme-dot': theme.pointColor } as CSSProperties} />
              </span>
              <span className="theme-chip__name">{theme.name}</span>
            </button>
          );
        })}
      </div>
      <p className="panel-hint">지도 스타일과 선·지점·국가 색을 한 번에 바꿔요.</p>
    </Section>
  );
}

function MapOptionsSection() {
  const settings = useSettings(MAP_OPTION_KEYS);
  if (!settings) return null;
  return (
    <Section title="지도">
      <Field label="투영" layout="row">
        <Segmented label="투영" value={settings.projection} options={PROJECTION_OPTIONS} onChange={(projection) => setSettings({ projection })} />
      </Field>
      <Toggle label="3D 지형" hint="카메라를 기울여 산과 계곡을 입체로 보여 줘요." checked={settings.terrain3d} onChange={(terrain3d) => setSettings({ terrain3d })} />
      <Toggle label="미니어처" hint="위아래를 흐리게 해 모형처럼 보이게 해요." checked={settings.tiltShift} onChange={(tiltShift) => setSettings({ tiltShift })} />
      <Toggle label="지명 표시" checked={settings.showLabels} onChange={(showLabels) => setSettings({ showLabels })} />
      <Field label="지명 언어" layout="row" hint={settings.labelLanguage === 'local' ? '그 나라에서 쓰는 이름 그대로 보여 줘요.' : undefined}>
        <Segmented
          label="지명 언어"
          value={settings.labelLanguage}
          options={LABEL_LANGUAGE_OPTIONS}
          disabled={!settings.showLabels}
          onChange={(labelLanguage) => setSettings({ labelLanguage })}
        />
      </Field>
    </Section>
  );
}

function RouteSection() {
  const settings = useSettings(ROUTE_KEYS);
  if (!settings) return null;
  return (
    <Section title="경로">
      <Field label="선 색" layout="row">
        <ColorInput label="경로 선 색" value={settings.lineColor} onChange={(lineColor) => setSettings({ lineColor })} />
      </Field>
      <Field label="선 굵기" layout="row">
        <Slider label="경로 선 굵기" value={settings.lineWidth} min={1} max={12} step={0.5} format={(width) => `${width}px`} onChange={(lineWidth) => setSettings({ lineWidth })} />
      </Field>
      <Field label="선 모양" layout="row">
        <Segmented label="경로 선 모양" value={settings.lineStyle} options={LINE_STYLE_OPTIONS} onChange={(lineStyle) => setSettings({ lineStyle })} />
      </Field>
      <Field label="지점 색" layout="row">
        <ColorInput label="지점 색" value={settings.pointColor} onChange={(pointColor) => setSettings({ pointColor })} />
      </Field>
    </Section>
  );
}

function CountrySection() {
  const settings = useSettings(COUNTRY_KEYS);
  if (!settings) return null;
  const supportedNames = MAP_STYLE_OPTIONS.filter((option) => COUNTRY_FILL_STYLES.includes(option.value)).map((option) => option.label);
  const shownOnCurrentStyle = COUNTRY_FILL_STYLES.includes(settings.style);
  return (
    <Section title="방문 국가">
      <Toggle
        label="방문 국가 채우기"
        hint={shownOnCurrentStyle ? '지나간 나라를 색으로 칠해요.' : `지금 지도 스타일에서는 보이지 않아요. ${supportedNames.join('·')} 스타일에서 보여요.`}
        checked={settings.countryFill}
        onChange={(countryFill) => setSettings({ countryFill })}
      />
      <Field label="채우기 색" layout="row">
        <ColorInput label="방문 국가 채우기 색" value={settings.countryFillColor} disabled={!settings.countryFill} onChange={(countryFillColor) => setSettings({ countryFillColor })} />
      </Field>
    </Section>
  );
}

export function StylePanel() {
  const filmIsOpen = useEditor((state) => state.film !== null);
  if (!filmIsOpen) return <NoFilm />;
  return (
    <div className="panel">
      <MapStyleSection />
      <ThemeSection />
      <MapOptionsSection />
      <RouteSection />
      <CountrySection />
    </div>
  );
}
