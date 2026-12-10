import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { searchPlaces, type Place } from '../../services/geocode';
import { useEditor } from '../store';
import { Icon } from '../ui';
import { flagEmoji } from './labels';

const DEBOUNCE_MS = 250;
const MIN_QUERY_LENGTH = 2;

type SearchStatus = 'idle' | 'loading' | 'empty' | 'error';

/** Results together with the text that produced them: only results for the text now in the field may be added. */
interface SearchResults {
  query: string;
  places: Place[];
}

const NO_RESULTS: SearchResults = { query: '', places: [] };

export function PlaceSearch() {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState(NO_RESULTS);
  const [status, setStatus] = useState<SearchStatus>('idle');
  const [highlighted, setHighlighted] = useState(0);
  const [open, setOpen] = useState(false);
  /** Text for which Enter was pressed before its results arrived: its first result is added when they do. */
  const addOnArrival = useRef<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();

  const text = query.trim();
  const results = found.places;
  /** While newer text is being searched the old results stay on screen, dimmed, so the list does not jump; they cannot be picked. */
  const current = found.query === text;

  const add = (place: Place) => {
    useEditor.getState().addPlace(place);
    addOnArrival.current = null;
    setQuery('');
    setFound(NO_RESULTS);
    setStatus('idle');
  };

  useEffect(() => {
    if (text.length < MIN_QUERY_LENGTH) {
      setFound(NO_RESULTS);
      setStatus('idle');
      return;
    }
    const controller = new AbortController();
    setStatus('loading');
    const timer = window.setTimeout(() => {
      searchPlaces(text, { signal: controller.signal }).then(
        (places) => {
          if (controller.signal.aborted) return;
          if (addOnArrival.current === text && places.length > 0) {
            add(places[0]);
            return;
          }
          addOnArrival.current = null;
          setFound({ query: text, places });
          setHighlighted(0);
          setStatus(places.length > 0 ? 'idle' : 'empty');
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          console.error('Place search failed', error);
          addOnArrival.current = null;
          setFound(NO_RESULTS);
          setStatus('error');
        },
      );
    }, DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      // An Enter waiting for these results must not carry over to whatever is typed next.
      addOnArrival.current = null;
    };
  }, [text]);

  useEffect(() => {
    listRef.current?.children[highlighted]?.scrollIntoView({ block: 'nearest' });
  }, [highlighted]);

  const dismiss = () => {
    addOnArrival.current = null;
    setOpen(false);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Hangul IME: Enter/arrows that finish a composition must not act on the list.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!current || results.length === 0) return;
      event.preventDefault();
      setOpen(true);
      setHighlighted((index) => (index + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (current && results.length > 0) add(results[Math.min(highlighted, results.length - 1)]);
      else if (status === 'loading') addOnArrival.current = text;
    } else if (event.key === 'Escape') {
      if (open && (results.length > 0 || status !== 'idle')) dismiss();
      else setQuery('');
    }
  };

  const showList = open && results.length > 0;
  const message = status === 'empty' ? '찾는 장소가 없어요. 다른 이름으로 검색해 보세요.' : status === 'error' ? '검색하지 못했어요. 연결 상태를 확인해 주세요.' : null;

  return (
    <div className="place-search">
      <div className="place-search__field">
        <Icon name="search" size={16} />
        <input
          className="place-search__input"
          type="search"
          role="combobox"
          aria-label="장소 검색"
          aria-expanded={showList}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={showList && current ? `${listId}-${highlighted}` : undefined}
          placeholder="도시, 공항, 명소 검색"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="search"
          value={query}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={dismiss}
          onKeyDown={onKeyDown}
        />
        {status === 'loading' ? <span className="spinner" role="status" aria-label="검색 중" /> : null}
      </div>
      {showList ? (
        <ul className="place-search__results" id={listId} role="listbox" aria-label="검색 결과" aria-busy={!current} data-stale={!current || undefined} ref={listRef}>
          {results.map((place, index) => (
            <li
              key={`${place.lngLat[0]},${place.lngLat[1]},${index}`}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={current && index === highlighted}
              aria-disabled={!current}
              className="place-search__option"
              // Keeps focus in the input so the next place can be typed straight away.
              onPointerDown={(event) => event.preventDefault()}
              onPointerEnter={() => setHighlighted(index)}
              onClick={() => {
                if (current) add(place);
              }}
            >
              <span className="place-search__name">
                {place.name}
                {place.countryCode ? <span className="place-search__flag">{flagEmoji(place.countryCode)}</span> : null}
              </span>
              {place.label && place.label !== place.name ? <span className="place-search__label">{place.label}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {open && message ? (
        <p className="place-search__message" role="status">
          {message}
        </p>
      ) : null}
    </div>
  );
}
