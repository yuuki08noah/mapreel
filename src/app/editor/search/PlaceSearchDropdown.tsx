import { useId, useState, type KeyboardEvent } from 'react';
import { useMessages } from '../../../i18n';
import { Icon } from '../../ui';
import { searchMessages } from './messages';
import { PlaceOptions } from './PlaceOptions';
import { keepFocus, usePlacePick } from './usePlacePick';
import { usePlaceSearch } from './usePlaceSearch';

/** Desktop layout: results drop down under the field; after each add the field is empty and still focused. */
export function PlaceSearchDropdown() {
  const t = useMessages(searchMessages);
  const search = usePlaceSearch();
  const { inputRef, compositionHandlers, pick } = usePlacePick(search);
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(0);
  /** The highlight was moved by hand, so Enter means that row rather than the best match for the text. */
  const [chosen, setChosen] = useState(false);
  const listId = useId();

  const places = search.results;
  const showList = open && places.length > 0;
  const activeIndex = Math.min(highlighted, places.length - 1);
  const note = search.waitingToAdd ? t.addWhenFoundNote : search.message ? t[search.message] : null;

  const highlight = (index: number) => {
    setHighlighted(index);
    setChosen(true);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Hangul IME: Enter/arrows that finish a composition must not act on the list.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (places.length === 0) return;
      event.preventDefault();
      if (showList) highlight((activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + places.length) % places.length);
      else setOpen(true);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (showList && chosen) pick(places[activeIndex]);
      else search.submit();
    } else if (event.key === 'Escape') {
      if (showList || (open && note)) setOpen(false);
      else search.setText('');
    }
  };

  return (
    <div className="search-box">
      <div className="search-field">
        <Icon name="search" size={16} />
        <input
          ref={inputRef}
          className="search-field__input"
          type="text"
          role="combobox"
          aria-label={t.searchPlaces}
          aria-expanded={showList}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={showList ? `${listId}-${activeIndex}` : undefined}
          placeholder={t.placeholder}
          autoComplete="off"
          spellCheck={false}
          value={search.text}
          onChange={(event) => {
            search.setText(event.currentTarget.value);
            setOpen(true);
            setHighlighted(0);
            setChosen(false);
          }}
          onFocus={() => {
            search.warmUp();
            setOpen(true);
          }}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
          {...compositionHandlers}
        />
        {search.searching ? <span className="spinner" role="status" aria-label={t.searching} /> : null}
      </div>
      {showList ? (
        <div className="search-dropdown" onPointerDown={keepFocus} onMouseDown={keepFocus}>
          <PlaceOptions id={listId} label={t.results} places={places} activeIndex={activeIndex} onActivate={highlight} onPick={pick} />
        </div>
      ) : null}
      {open && note ? (
        <p className="search-box__note" role="status">
          {note}
        </p>
      ) : null}
      <p className="visually-hidden" role="status">
        {search.added ? t.added(search.added.name) : null}
      </p>
    </div>
  );
}
