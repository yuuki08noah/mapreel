import { useEffect, useMemo, useState } from 'react';
import { useLanguage } from '../../../i18n';
import { isGazetteerReady, preloadGazetteer, searchLocalPlaces } from '../../../services/gazetteer';
import { mergePlaces, searchPlaces, type Place } from '../../../services/geocode';
import { useEditor } from '../../store';
import { isRelatedQuery, remoteQueryFor } from './placeText';
import { readRecentPlaces, recentPlaceIn, storeRecentPlaces, withRecentPlace } from './recentPlaces';

const REMOTE_DEBOUNCE_MS = 200;
/** One syllable is usually the start of a longer name: it is asked for only when the typing stops there (괌, 빈). */
const SINGLE_CHARACTER_DEBOUNCE_MS = 700;
const ENTER_WAIT_MS = 2000;
const ADDED_NOTICE_MS = 1800;
const RESULT_LIMIT = 10;
const GAZETTEER_WARMUP_DELAY_MS = 1500;
const NO_PLACES: Place[] = [];

interface RemoteResults {
  /** The request these places answer; they stay on screen while the text moves on, until the next answer replaces them. */
  query: string;
  places: Place[];
  /** False while a slower provider may still add to `places`. */
  settled: boolean;
  failed: boolean;
}

const NO_REMOTE: RemoteResults = { query: '', places: NO_PLACES, settled: true, failed: false };

export interface AddedStop {
  stopId: string;
  name: string;
}

export interface PlaceSearchModel {
  text: string;
  setText(text: string): void;
  /** Offline matches for the text first, then what the geocoding service found. Every entry can be added as shown. */
  results: Place[];
  /** The geocoding service has not finished answering for the text in the field. */
  searching: boolean;
  /** Enter was pressed before any result for the text arrived; the first one to arrive is added. */
  waitingToAdd: boolean;
  /** Why there is nothing to pick, once that is known. */
  message: 'searchFailed' | 'noMatches' | null;
  recents: Place[];
  clearRecents(): void;
  /** The stop added last, for a short confirmation; null again after a moment. */
  added: AddedStop | null;
  /** Ids of the stops added since `startSession`, oldest first. */
  sessionStopIds: string[];
  startSession(): void;
  add(place: Place): void;
  /** Enter: adds the top result for the text in the field, waiting briefly for it when none has arrived yet. */
  submit(): void;
  /** Starts loading the offline index; call when the field is about to be used. */
  warmUp(): void;
}

export function usePlaceSearch(): PlaceSearchModel {
  const language = useLanguage();
  const [text, setText] = useState('');
  const [remote, setRemote] = useState(NO_REMOTE);
  const [gazetteerReady, setGazetteerReady] = useState(isGazetteerReady);
  const [awaitedQuery, setAwaitedQuery] = useState<string | null>(null);
  const [recents, setRecents] = useState(readRecentPlaces);
  // Stored in whatever language they were picked in; shown, and stored again on the next add, in the current one.
  const shownRecents = useMemo(() => recents.map((recent) => recentPlaceIn(recent, language)), [recents, language, gazetteerReady]);
  const [added, setAdded] = useState<AddedStop | null>(null);
  const [sessionStopIds, setSessionStopIds] = useState<string[]>([]);

  const remoteQuery = remoteQueryFor(text);
  // Synchronous on purpose: these are on screen in the same frame as the keystroke, also in the middle of an IME composition.
  const local = useMemo(() => (text.trim() === '' ? NO_PLACES : searchLocalPlaces(text, undefined, language)), [text, gazetteerReady, language]);
  const remotePlaces = remoteQuery !== null && isRelatedQuery(remote.query, remoteQuery) ? remote.places : NO_PLACES;
  const results = useMemo(() => mergePlaces(local, remotePlaces, RESULT_LIMIT), [local, remotePlaces]);
  const answered = remote.query === remoteQuery;
  const searching = remoteQuery !== null && !(answered && remote.settled);
  /** The first row belongs to the text now in the field, not to an earlier one that is still on screen. */
  const topIsCurrent = results.length > 0 && (local.length > 0 || answered);

  const warmUp = () => {
    if (gazetteerReady) return;
    preloadGazetteer().then(
      () => setGazetteerReady(true),
      () => undefined,
    );
  };

  // Shortly after the editor's first paint, so that on a slow connection the first keystroke already has offline matches.
  useEffect(() => {
    const timer = window.setTimeout(warmUp, GAZETTEER_WARMUP_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (remoteQuery === null) return;
    const controller = new AbortController();
    const show = (places: Place[], settled: boolean) => {
      if (!controller.signal.aborted) setRemote({ query: remoteQuery, places, settled, failed: false });
    };
    const timer = window.setTimeout(
      () => {
        searchPlaces(remoteQuery, { lang: language, signal: controller.signal, onPartial: (places) => show(places, false) }).then(
          (places) => show(places, true),
          (error: unknown) => {
            if (controller.signal.aborted) return;
            console.error('Place search failed', error);
            setRemote({ query: remoteQuery, places: NO_PLACES, settled: true, failed: true });
          },
        );
      },
      remoteQuery.length === 1 ? SINGLE_CHARACTER_DEBOUNCE_MS : REMOTE_DEBOUNCE_MS,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [remoteQuery, language]);

  const add = (place: Place) => {
    useEditor.getState().addPlace(place);
    const stops = useEditor.getState().film?.stops;
    const stop = stops?.[stops.length - 1];
    if (!stop) return;
    setText('');
    setAwaitedQuery(null);
    setAdded({ stopId: stop.id, name: stop.name });
    setSessionStopIds((ids) => [...ids, stop.id]);
    const nextRecents = withRecentPlace(shownRecents, place);
    setRecents(nextRecents);
    storeRecentPlaces(nextRecents);
  };

  useEffect(() => {
    if (awaitedQuery === null) return;
    if (awaitedQuery !== remoteQuery || (!searching && results.length === 0)) setAwaitedQuery(null);
    else if (topIsCurrent) add(results[0]);
  });

  useEffect(() => {
    if (awaitedQuery === null) return;
    const timer = window.setTimeout(() => setAwaitedQuery(null), ENTER_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [awaitedQuery]);

  useEffect(() => {
    if (!added) return;
    const timer = window.setTimeout(() => setAdded(null), ADDED_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [added]);

  let message: PlaceSearchModel['message'] = null;
  if (remoteQuery !== null && !searching && results.length === 0) message = remote.failed ? 'searchFailed' : 'noMatches';

  return {
    text,
    setText,
    results,
    searching,
    waitingToAdd: awaitedQuery !== null,
    message,
    recents: shownRecents,
    clearRecents() {
      setRecents(NO_PLACES);
      storeRecentPlaces(NO_PLACES);
    },
    added,
    sessionStopIds,
    startSession() {
      setSessionStopIds([]);
      setAdded(null);
    },
    add,
    submit() {
      if (topIsCurrent) add(results[0]);
      else if (searching) setAwaitedQuery(remoteQuery);
    },
    warmUp,
  };
}
