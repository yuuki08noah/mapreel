import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { Stop } from '../../../core/types';
import { useLanguage } from '../../../i18n';
import { useEditor } from '../../store';
import { Icon } from '../../ui';
import { flagEmoji } from '../labels';
import { searchMessages } from './messages';
import { fitToVisualViewport } from './fitToVisualViewport';
import { PlaceOptions } from './PlaceOptions';
import { SUGGESTED_PLACES } from './suggestedPlaces';
import { keepFocus, usePlacePick } from './usePlacePick';
import { usePlaceSearch } from './usePlaceSearch';

const NO_STOPS: Stop[] = [];
/** Marks the history entry pushed while the sheet is open, so the back button closes the sheet instead of leaving the editor. */
const HISTORY_MARK = 'placeSearchOpen';

function sheetIsOnTopOfHistory(): boolean {
  const state: unknown = window.history.state;
  return typeof state === 'object' && state !== null && HISTORY_MARK in state;
}

/** Phone layout: the field in the route panel is only a button; searching happens in a full-screen sheet that stays
 *  open while one stop after another is added. */
export function PlaceSearchSheet() {
  const language = useLanguage();
  const t = searchMessages[language];
  const search = usePlaceSearch();
  const { inputRef, compositionHandlers, pick } = usePlacePick(search);
  const [open, setOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const stopChipsRef = useRef<HTMLUListElement>(null);
  const listId = useId();
  const stops = useEditor((state) => state.film?.stops ?? NO_STOPS);

  const typed = search.text.trim() !== '';
  const hasOptions = typed && search.results.length > 0;
  /** Null again as soon as the stop is taken back out with its chip. */
  const added = search.added && stops.some((stop) => stop.id === search.added?.stopId) ? search.added : null;

  const openSheet = () => {
    const dialog = dialogRef.current;
    if (!dialog || dialog.open) return;
    search.startSession();
    search.warmUp();
    dialog.showModal();
    // Inside the tap itself: iOS raises the keyboard only for a focus that a touch asked for.
    inputRef.current?.focus({ preventScroll: true });
    window.history.pushState({ ...window.history.state, [HISTORY_MARK]: true }, '');
    setOpen(true);
  };

  const closeSheet = () => {
    if (!open) return;
    setOpen(false);
    search.setText('');
    const dialog = dialogRef.current;
    if (dialog?.open) dialog.close();
    if (sheetIsOnTopOfHistory()) window.history.back();
  };
  const closeFromHistory = useEffectEvent(closeSheet);

  useEffect(() => {
    if (!open) return;
    const onPopState = () => closeFromHistory();
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [open]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (open && dialog) return fitToVisualViewport(dialog);
  }, [open]);

  useEffect(() => {
    const chips = stopChipsRef.current;
    if (open && chips) chips.scrollLeft = chips.scrollWidth;
  }, [open, stops.length]);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // An Enter that only finishes a Hangul syllable; the keyboard's search key arrives as the form's submit instead.
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.key !== 'Enter') return;
    event.preventDefault();
    search.submit();
  };

  return (
    <div className="search-box">
      <button type="button" className="search-field search-field--button" aria-haspopup="dialog" onClick={openSheet}>
        <Icon name="search" size={16} />
        <span>{t.placeholder}</span>
      </button>
      <dialog
        ref={dialogRef}
        className="search-sheet"
        aria-label={t.searchPlaces}
        onCancel={(event) => {
          event.preventDefault();
          closeSheet();
        }}
        onClose={closeSheet}
      >
        <form
          className="search-sheet__bar"
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            search.submit();
          }}
        >
          <button type="button" className="search-sheet__bar-button" aria-label={t.closeSearch} onClick={closeSheet}>
            <Icon name="back" size={20} />
          </button>
          <div className="search-field">
            <input
              ref={inputRef}
              className="search-field__input"
              type="text"
              role="combobox"
              aria-label={t.searchPlaces}
              aria-expanded={hasOptions}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={hasOptions ? `${listId}-0` : undefined}
              placeholder={t.placeholder}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              enterKeyHint="search"
              value={search.text}
              onChange={(event) => search.setText(event.currentTarget.value)}
              onKeyDown={onKeyDown}
              {...compositionHandlers}
            />
            {typed ? (
              <button
                type="button"
                className="search-field__clear"
                aria-label={t.clear}
                onPointerDown={keepFocus}
                onMouseDown={keepFocus}
                onClick={() => {
                  search.setText('');
                  inputRef.current?.focus({ preventScroll: true });
                }}
              >
                <Icon name="close" size={12} />
              </button>
            ) : null}
          </div>
          <button type="button" className="search-sheet__bar-button search-sheet__done" onClick={closeSheet}>
            {t.done}
          </button>
        </form>

        {stops.length > 0 ? (
          <ul className="search-sheet__stops" aria-label={t.stopsSoFar} ref={stopChipsRef} onPointerDown={keepFocus} onMouseDown={keepFocus}>
            {stops.map((stop, index) => (
              <li key={stop.id} className="search-chip" data-added={stop.id === search.added?.stopId || undefined}>
                <span className="search-chip__number">{index + 1}</span>
                <span className="search-chip__name">{stop.name}</span>
                {search.sessionStopIds.includes(stop.id) ? (
                  <button type="button" className="search-chip__remove" aria-label={t.removeStop(stop.name)} onClick={() => useEditor.getState().removeStop(index)}>
                    <Icon name="close" size={12} />
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}

        <div className="search-sheet__body" onPointerDown={keepFocus} onMouseDown={keepFocus}>
          {typed ? (
            <>
              <PlaceOptions id={listId} label={t.results} places={search.results} activeIndex={0} onPick={pick} />
              {search.searching ? (
                <p className="search-sheet__note" role="status">
                  <span className="spinner" aria-hidden="true" />
                  {search.waitingToAdd ? t.addWhenFound : search.results.length > 0 ? t.findingMore : t.finding}
                </p>
              ) : null}
              {search.message ? (
                <p className="search-sheet__note" role="status">
                  {t[search.message]}
                </p>
              ) : null}
            </>
          ) : (
            <>
              {search.recents.length > 0 ? (
                <section>
                  <div className="search-sheet__heading">
                    <h3>{t.recent}</h3>
                    <button type="button" className="search-sheet__heading-action" onClick={search.clearRecents}>
                      {t.clear}
                    </button>
                  </div>
                  <PlaceOptions id={listId} label={t.recent} places={search.recents} activeIndex={-1} onPick={pick} />
                </section>
              ) : null}
              <section>
                <div className="search-sheet__heading">
                  <h3>{t.popular}</h3>
                </div>
                <div className="search-suggestions">
                  {SUGGESTED_PLACES[language].map((place) => (
                    <button key={place.name} type="button" className="search-suggestion" aria-label={t.addPlace(place.name, '')} onClick={() => pick(place)}>
                      <span aria-hidden="true">{flagEmoji(place.countryCode)}</span>
                      {place.name}
                    </button>
                  ))}
                </div>
              </section>
            </>
          )}
        </div>

        <p className="search-sheet__added" role="status">
          {added ? (
            <>
              <Icon name="check" size={16} />
              <span>{t.added(added.name)}</span>
            </>
          ) : null}
        </p>
      </dialog>
    </div>
  );
}
