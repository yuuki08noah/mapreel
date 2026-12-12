import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Aspect } from '../../core/types';
import { LANGUAGES, intlLocale, setLanguage, useLanguage, useMessages } from '../../i18n';
import { inBothLanguages } from '../messages';
import { navigate } from '../router';
import { SafetyBanner } from '../safety/SafetyBanner';
import { shareMessages } from '../share/messages';
import { prepareFilmLink } from '../share/shareFilm';
import { useFilmLinkShare } from '../share/useFilmLinkShare';
import { Snackbar } from '../Snackbar';
import { saveNow, useEditor } from '../store';
import { Button, Icon, IconButton, Menu, Segmented, type MenuEntry } from '../ui';
import { InlineText } from './InlineText';
import { editorMessages } from './messages';
import '../safety/safety.css';

const ASPECT_OPTIONS: { value: Aspect; label: string }[] = [
  { value: '16:9', label: '16:9' },
  { value: '9:16', label: '9:16' },
  { value: '1:1', label: '1:1' },
];

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const UNDO_SHORTCUT = isMac ? '⌘Z' : 'Ctrl+Z';
const REDO_SHORTCUT = isMac ? '⇧⌘Z' : 'Ctrl+Shift+Z';
const NOTICE_VISIBLE_MS = 5000;
const MORE_ICON_PATH = 'M12 4a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm0 6a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm0 6a2 2 0 1 1 0 4 2 2 0 0 1 0-4z';

// Matches the width below which safety.css hides the aspect switch; the overflow menu offers it instead.
const narrowBar = window.matchMedia('(max-width: 479px)');
const isNarrowBar = (): boolean => narrowBar.matches;

function subscribeToNarrowBar(onChange: () => void): () => void {
  narrowBar.addEventListener('change', onChange);
  return () => narrowBar.removeEventListener('change', onChange);
}

function SaveStatus() {
  const language = useLanguage();
  const t = editorMessages[language];
  const savedTimeFormat = useMemo(() => new Intl.DateTimeFormat(intlLocale(language), { timeStyle: 'short' }), [language]);
  const status = useEditor((state) => state.saveStatus);
  const lastSavedAt = useEditor((state) => state.lastSavedAt);
  if (status === 'error') {
    return (
      <button type="button" className="save-status" data-status="error" onClick={() => void saveNow()}>
        <Icon name="warning" size={14} />
        {t.notSavedRetry}
      </button>
    );
  }
  const saving = status === 'saving';
  return (
    <span className="save-status" data-status={status} title={saving || lastSavedAt === null ? t.savedRightAway : t.savedAt(savedTimeFormat.format(lastSavedAt))}>
      {saving ? <span className="spinner" aria-hidden="true" /> : <Icon name="check" size={14} />}
      {saving ? t.saving : t.saved}
    </span>
  );
}

/** Packs the open film's compact link ahead of the tap that will send it (see `prepareFilmLink`). */
function prepareOpenFilmLink(): void {
  const film = useEditor.getState().film;
  if (film && film.stops.length > 0) prepareFilmLink(film);
}

export function TopBar() {
  const language = useLanguage();
  const t = editorMessages[language];
  const linkOmitsMedia = useMessages(shareMessages).linkOmitsMedia;
  const name = useEditor((state) => state.film?.name ?? '');
  const aspect = useEditor((state) => state.film?.settings.aspect ?? '16:9');
  const hasStops = useEditor((state) => (state.film?.stops.length ?? 0) > 0);
  const canUndo = useEditor((state) => state.canUndo);
  const canRedo = useEditor((state) => state.canRedo);
  const { rename, undo, redo, setSettings, setTab } = useEditor.getState();
  const leaveUnsaved = useRef(false);
  const narrow = useSyncExternalStore(subscribeToNarrowBar, isNarrowBar);
  const [notice, setNotice] = useState<string | null>(null);
  const linkBackup = useFilmLinkShare(setNotice);

  useEffect(() => {
    if (notice === null) return;
    const timer = window.setTimeout(setNotice, NOTICE_VISIBLE_MS, null);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // Changes each time a save lands: the film is then at rest, the moment to pack its link for the next tap.
  const savedAt = useEditor((state) => (state.saveStatus === 'saved' ? (state.lastSavedAt ?? 0) : -1));
  useEffect(() => {
    if (savedAt >= 0) prepareOpenFilmLink();
  }, [savedAt]);

  const leave = async () => {
    // The unsaved version is kept as a draft either way; the first press only makes sure the failure is seen.
    if ((await saveNow()) || leaveUnsaved.current) {
      navigate({ name: 'library' });
      return;
    }
    leaveUnsaved.current = true;
    useEditor.setState({ error: inBothLanguages(editorMessages, (messages) => messages.leaveUnsaved) });
  };

  const copyLink = () => {
    const film = useEditor.getState().film;
    if (film) linkBackup.share(film);
  };

  const menuItems: MenuEntry[] = [{ id: 'copy-link', label: t.copyLink, icon: 'link', hint: linkOmitsMedia, disabled: !hasStops, onSelect: copyLink }];
  if (narrow) {
    menuItems.push('separator');
    for (const option of ASPECT_OPTIONS) {
      menuItems.push({ id: option.value, label: t.aspectRatioOption(option.label), checked: option.value === aspect, onSelect: () => setSettings({ aspect: option.value }) });
    }
  }
  menuItems.push('separator');
  for (const option of LANGUAGES) {
    menuItems.push({ id: `language-${option.value}`, label: <span lang={option.value}>{option.label}</span>, checked: option.value === language, onSelect: () => setLanguage(option.value) });
  }

  return (
    <div className="topbar-area">
      <header className="topbar">
        <IconButton label={t.back} icon="back" onClick={leave} />
        <InlineText className="topbar__name" value={name} label={t.videoName} onCommit={rename} />
        <SaveStatus />
        <div className="topbar__history">
          <IconButton label={t.undo(UNDO_SHORTCUT)} icon="undo" disabled={!canUndo} onClick={undo} />
          <IconButton label={t.redo(REDO_SHORTCUT)} icon="redo" disabled={!canRedo} onClick={redo} />
        </div>
        <div className="topbar__aspect">
          <Segmented label={t.aspectRatio} value={aspect} options={ASPECT_OPTIONS} onChange={(value) => setSettings({ aspect: value })} />
        </div>
        <Menu
          label={t.more}
          placement="bottom-end"
          items={menuItems}
          trigger={(triggerProps) => (
            <button type="button" className="ui-icon-btn ui-icon-btn--md" aria-label={t.more} {...triggerProps} onPointerDown={prepareOpenFilmLink} onFocus={prepareOpenFilmLink}>
              <svg className="ui-icon" width={16} height={16} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <path d={MORE_ICON_PATH} fill="currentColor" />
              </svg>
            </button>
          )}
        />
        <Button variant="primary" className="topbar__export" onClick={() => setTab('export')}>
          <Icon name="download" size={16} />
          <span className="topbar__export-label">{t.export}</span>
        </Button>
      </header>
      <SafetyBanner place="editor" film={() => useEditor.getState().film} />
      {notice === null ? null : <Snackbar message={notice} onDismiss={() => setNotice(null)} />}
      {linkBackup.fallback}
    </div>
  );
}
