// OWNER: panels agent. Style tab: map style, colour themes, map options, route line, visited-country fill.
import type { CSSProperties } from 'react';
import type { FilmSettings, LabelLanguage, MapStyleId } from '../../core/types';
import { useLanguage, useMessages, type Language } from '../../i18n';
import { MAP_STYLES } from '../../map/scene';
import { useEditor } from '../store';
import { ChoiceGrid, ColorInput, Field, Icon, Section, Segmented, Slider, Toggle } from '../ui';
import { NoFilm } from './PanelEmpty';
import { setSettings, useSettings } from './editorState';
import { styleMessages } from './messages';
import './panels.css';

interface MapStyleOption {
  value: MapStyleId;
  label: string;
  swatch: string;
  remote: boolean;
  /** Picks which way the thumbnail's land shape is shaded so it stays visible on the swatch. */
  dark: boolean;
}

function isDarkHexColor(color: string): boolean {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!match) return false;
  const luminance = 0.2126 * parseInt(match[1], 16) + 0.7152 * parseInt(match[2], 16) + 0.0722 * parseInt(match[3], 16);
  return luminance < 110;
}

function mapStyleOptions(language: Language): MapStyleOption[] {
  return MAP_STYLES.map((style) => ({
    value: style.id,
    label: style.label[language],
    swatch: style.swatch,
    remote: style.remote,
    dark: isDarkHexColor(style.swatch),
  }));
}

/** Built once per language so the picker keeps stable options between renders. */
const MAP_STYLE_OPTIONS: Record<Language, MapStyleOption[]> = { en: mapStyleOptions('en'), ko: mapStyleOptions('ko') };

interface ColorTheme {
  id: keyof (typeof styleMessages)['en']['themeNames'];
  style: MapStyleId;
  lineColor: string;
  pointColor: string;
  countryFillColor: string;
}

const COLOR_THEMES: ColorTheme[] = [
  { id: 'coral', style: 'classic', lineColor: '#ff5a36', pointColor: '#ffffff', countryFillColor: '#ffb347' },
  { id: 'midnight', style: 'dark', lineColor: '#5ad1ff', pointColor: '#eaf8ff', countryFillColor: '#27507a' },
  { id: 'paper', style: 'light', lineColor: '#1f2937', pointColor: '#ffffff', countryFillColor: '#d6d3c9' },
  { id: 'forest', style: 'outdoor', lineColor: '#e4572e', pointColor: '#fff8e7', countryFillColor: '#7fb069' },
  { id: 'sunset', style: 'liberty', lineColor: '#ef476f', pointColor: '#fff1d6', countryFillColor: '#ffd166' },
  { id: 'aurora', style: 'satellite', lineColor: '#7cffb2', pointColor: '#ffffff', countryFillColor: '#3ddc97' },
];

const MAP_STYLE_KEYS = ['style', 'lineColor', 'lineStyle', 'pointColor'] as const;
const THEME_KEYS = ['style', 'lineColor', 'pointColor', 'countryFillColor'] as const;
const MAP_OPTION_KEYS = ['projection', 'terrain3d', 'tiltShift', 'showLabels', 'labelLanguage'] as const;
const ROUTE_KEYS = ['lineColor', 'lineWidth', 'lineStyle', 'pointColor'] as const;
const COUNTRY_KEYS = ['countryFill', 'countryFillColor', 'style'] as const;

/** The map draws the visited-country layer on these styles only (see FilmSettings.countryFill). */
const COUNTRY_FILL_STYLES: readonly MapStyleId[] = ['classic', 'light', 'dark'];

function MapStyleSection() {
  const language = useLanguage();
  const copy = styleMessages[language];
  const settings = useSettings(MAP_STYLE_KEYS);
  if (!settings) return null;
  const options = MAP_STYLE_OPTIONS[language];
  const selectedOption = options.find((option) => option.value === settings.style);
  const previewColors = { '--style-line': settings.lineColor, '--style-point': settings.pointColor } as CSSProperties;
  return (
    <Section title={copy.mapStyle}>
      <div style={previewColors} data-line-style={settings.lineStyle}>
        <ChoiceGrid
          label={copy.mapStyle}
          value={settings.style}
          options={options}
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
      <p className="panel-hint">{selectedOption?.remote ? copy.remoteStyleHint : copy.localStyleHint}</p>
    </Section>
  );
}

function ThemeSection() {
  const copy = useMessages(styleMessages);
  const settings = useSettings(THEME_KEYS);
  if (!settings) return null;
  return (
    <Section title={copy.colorThemes}>
      <div className="theme-grid">
        {COLOR_THEMES.map((theme) => {
          const styleAvailable = MAP_STYLES.some((style) => style.id === theme.style);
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
              <span className="theme-chip__name">{copy.themeNames[theme.id]}</span>
            </button>
          );
        })}
      </div>
      <p className="panel-hint">{copy.themeHint}</p>
    </Section>
  );
}

function MapOptionsSection() {
  const copy = useMessages(styleMessages);
  const settings = useSettings(MAP_OPTION_KEYS);
  if (!settings) return null;
  const projectionOptions: { value: FilmSettings['projection']; label: string }[] = [
    { value: 'globe', label: copy.globe },
    { value: 'mercator', label: copy.flat },
  ];
  const labelLanguageOptions: { value: LabelLanguage; label: string }[] = [
    { value: 'auto', label: copy.labelAuto },
    { value: 'ko', label: copy.labelKorean },
    { value: 'en', label: copy.labelEnglish },
    { value: 'local', label: copy.labelLocal },
  ];
  return (
    <Section title={copy.map}>
      <Field label={copy.projection} layout="row">
        <Segmented label={copy.projection} value={settings.projection} options={projectionOptions} onChange={(projection) => setSettings({ projection })} />
      </Field>
      <Toggle label={copy.terrain} hint={copy.terrainHint} checked={settings.terrain3d} onChange={(terrain3d) => setSettings({ terrain3d })} />
      <Toggle label={copy.miniature} hint={copy.miniatureHint} checked={settings.tiltShift} onChange={(tiltShift) => setSettings({ tiltShift })} />
      <Toggle label={copy.showLabels} checked={settings.showLabels} onChange={(showLabels) => setSettings({ showLabels })} />
      <Field label={copy.labelLanguage} layout="row" hint={settings.labelLanguage === 'local' ? copy.labelLocalHint : undefined}>
        <Segmented
          label={copy.labelLanguage}
          value={settings.labelLanguage}
          options={labelLanguageOptions}
          disabled={!settings.showLabels}
          onChange={(labelLanguage) => setSettings({ labelLanguage })}
        />
      </Field>
    </Section>
  );
}

function RouteSection() {
  const copy = useMessages(styleMessages);
  const settings = useSettings(ROUTE_KEYS);
  if (!settings) return null;
  const lineStyleOptions: { value: FilmSettings['lineStyle']; label: string }[] = [
    { value: 'solid', label: copy.solid },
    { value: 'dashed', label: copy.dashed },
  ];
  return (
    <Section title={copy.route}>
      <Field label={copy.lineColor} layout="row">
        <ColorInput label={copy.routeLineColor} value={settings.lineColor} onChange={(lineColor) => setSettings({ lineColor })} />
      </Field>
      <Field label={copy.lineWidth} layout="row">
        <Slider label={copy.routeLineWidth} value={settings.lineWidth} min={1} max={12} step={0.5} format={(width) => `${width}px`} onChange={(lineWidth) => setSettings({ lineWidth })} />
      </Field>
      <Field label={copy.lineStyle} layout="row">
        <Segmented label={copy.routeLineStyle} value={settings.lineStyle} options={lineStyleOptions} onChange={(lineStyle) => setSettings({ lineStyle })} />
      </Field>
      <Field label={copy.pointColor} layout="row">
        <ColorInput label={copy.pointColor} value={settings.pointColor} onChange={(pointColor) => setSettings({ pointColor })} />
      </Field>
    </Section>
  );
}

function CountrySection() {
  const language = useLanguage();
  const copy = styleMessages[language];
  const settings = useSettings(COUNTRY_KEYS);
  if (!settings) return null;
  const supportedNames = MAP_STYLE_OPTIONS[language].filter((option) => COUNTRY_FILL_STYLES.includes(option.value)).map((option) => option.label);
  const shownOnCurrentStyle = COUNTRY_FILL_STYLES.includes(settings.style);
  return (
    <Section title={copy.visitedCountries}>
      <Toggle
        label={copy.fillVisitedCountries}
        hint={shownOnCurrentStyle ? copy.fillHint : copy.fillHiddenOnStyle(supportedNames)}
        checked={settings.countryFill}
        onChange={(countryFill) => setSettings({ countryFill })}
      />
      <Field label={copy.fillColor} layout="row">
        <ColorInput label={copy.visitedCountryFillColor} value={settings.countryFillColor} disabled={!settings.countryFill} onChange={(countryFillColor) => setSettings({ countryFillColor })} />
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
