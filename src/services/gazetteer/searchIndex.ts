import { intlLocale, type Language } from '../../i18n';
import { CountryNamer } from '../../map/countryNames';
import type { Place } from '../geocode';
import { initialConsonants, isConsonantKey, searchKey } from './normalize';

/** places.json, written by scripts/build-gazetteer.mjs. Places are ordered best first; text columns hold one line per place. */
export interface GazetteerData {
  /** ISO 3166-1 alpha-2; '' for the few territories without one. */
  countryCodes: string[];
  /** Korean country names, parallel to `countryCodes`. */
  countryNames: string[];
  /** One letter per place: c city, a airport, p port, n country. */
  kinds: string;
  /** Korean display name, then aliases, '|' separated; empty for a place without a Korean name. */
  korean: string;
  /** English name, then other Latin spellings. */
  latin: string;
  /** IATA code of an airport. */
  codes: string;
  /** Index into `countryCodes`. */
  country: number[];
  /** 1e-4 degrees. */
  longitude: number[];
  latitude: number[];
  /** Tenths; about log10 of the population. */
  importance: number[];
  /** Places that share their name with another in the same country, and the region that tells them apart. */
  regionPlaces: number[];
  regionNames: string[];
  /** Korean form of each region name, parallel to `regionNames`; '' where the region has none. */
  koreanRegionNames: string[];
}

export interface GazetteerIndex {
  /** Best matches first: exact, then name prefix, then word prefix, then substring; within each by prominence.
   *  Names in either script match; results are named in `language`. */
  search(query: string, limit: number, language: Language): Place[];
  /** Search keys of every name of a place this index returned; null for any other place. */
  nameKeys(place: Place): string[] | null;
}

/** The key starts at the beginning of a name; otherwise at a later word of it. */
const NAME_START = 1;
/** Initial consonants of a Korean name ("ㄷㅋ" for 도쿄). */
const INITIALS = 2;

const KINDS: Record<string, string> = { c: 'city', a: 'airport', p: 'port', n: 'country' };
const HUBS: Record<string, Place['hub']> = { a: 'airport', p: 'port' };
/** A query naming a port ("부산항", "부산 항", "busan port", "ferry", "여객터미널") wants ports before the cities they are named after.
 *  Two syllables before 항 at least keep 포항 (a city) and 공항 out. */
const PORT_QUERY = /(?<![\p{L}\p{N}])(?:ports?|harbou?rs?|ferry|ferries|pier|jetty|wharf|quay|terminal|항|항구)(?![\p{L}\p{N}])|[가-힣]{2}(?<!공)항구?(?![가-힣])|터미널|부두|선착장|여객선|페리/iu;
const WORD_BREAK = /[\s\-–/]+/;
const MAXIMUM_RESULTS = 50;
/** Matches inside a name ("런던" in 이스트런던) are a long shot: a few of them, and only for a query with some substance. */
const MINIMUM_SUBSTRING_KEY_LENGTH = 3;
const MAXIMUM_SUBSTRING_RESULTS = 3;
/** Shorter queries are too vague to guess a typing slip in. */
const MINIMUM_TYPO_KEY_LENGTH = 4;
const MAXIMUM_TYPO_RESULTS = 3;

/** A jamo outside a syllable block: the syllable is still being composed. */
const UNFINISHED_SYLLABLE = /[\u3131-\u3163]/;

function isJamo(code: number): boolean {
  return code >= 0x3131 && code <= 0x3163;
}

function isVowel(code: number): boolean {
  return code >= 0x314f && code <= 0x3163;
}

/** True when `query` is one slip (a wrong, missing, extra or swapped key) away from the beginning of `key`. */
function isOneSlipFromPrefix(query: string, key: string): boolean {
  const length = query.length;
  let mismatch = 0;
  while (mismatch < length && mismatch < key.length && query.charCodeAt(mismatch) === key.charCodeAt(mismatch)) mismatch++;
  if (mismatch === length) return true;
  const matchesFrom = (queryStart: number, keyStart: number): boolean => {
    if (key.length - keyStart < length - queryStart) return false;
    for (let offset = 0; queryStart + offset < length; offset++) {
      if (query.charCodeAt(queryStart + offset) !== key.charCodeAt(keyStart + offset)) return false;
    }
    return true;
  };
  return (
    matchesFrom(mismatch + 1, mismatch + 1) ||
    matchesFrom(mismatch + 1, mismatch) ||
    matchesFrom(mismatch, mismatch + 1) ||
    (mismatch + 1 < length && query.charCodeAt(mismatch) === key.charCodeAt(mismatch + 1) && query.charCodeAt(mismatch + 1) === key.charCodeAt(mismatch) && matchesFrom(mismatch + 2, mismatch + 2))
  );
}

export function buildGazetteerIndex(data: GazetteerData): GazetteerIndex {
  const koreanNames = data.korean.split('\n');
  const latinNames = data.latin.split('\n');
  const codes = data.codes.split('\n');
  const placeCount = koreanNames.length;
  const regions = new Map<number, { en: string; ko: string }>();
  data.regionPlaces.forEach((placeIndex, index) => {
    const english = data.regionNames[index];
    regions.set(placeIndex, { en: english, ko: data.koreanRegionNames[index] || english });
  });
  /** The country place of each country, for naming the few territories the runtime has no English name for. */
  const countryPlaces = new Map<number, number>();

  const keys: string[] = [];
  const keyPlaces: number[] = [];
  const keyFlags: number[] = [];
  // Keys are filed place by place and places come best first, so every bucket lists its matches best first.
  const bucketsByFirstCharacter = new Map<string, number[]>();
  const bucketsByFirstTwoCharacters = new Map<string, number[]>();
  /** Every whole-name key behind a line break, for substring search with the engine's own string search. */
  let haystack = '';
  const haystackOffsets: number[] = [];
  const haystackPlaces: number[] = [];

  /** The keys of place p are keys[placeFirstKeys[p]] up to keys[placeFirstKeys[p + 1]]. */
  const placeFirstKeys = new Int32Array(placeCount + 1);
  let firstKeyOfPlace = 0;
  const addKey = (key: string, placeIndex: number, flags: number): void => {
    if (key === '') return;
    for (let index = firstKeyOfPlace; index < keys.length; index++) {
      if (keys[index] === key && keyFlags[index] === flags) return;
    }
    const keyIndex = keys.length;
    keys.push(key);
    keyPlaces.push(placeIndex);
    keyFlags.push(flags);
    const first = key[0];
    const firstBucket = bucketsByFirstCharacter.get(first);
    if (firstBucket) firstBucket.push(keyIndex);
    else bucketsByFirstCharacter.set(first, [keyIndex]);
    if (key.length >= 2) {
      const firstTwo = key.slice(0, 2);
      const secondBucket = bucketsByFirstTwoCharacters.get(firstTwo);
      if (secondBucket) secondBucket.push(keyIndex);
      else bucketsByFirstTwoCharacters.set(firstTwo, [keyIndex]);
    }
    if (flags === NAME_START) {
      haystackOffsets.push(haystack.length);
      haystackPlaces.push(placeIndex);
      haystack += `\n${key}`;
    }
  };
  const addName = (name: string, placeIndex: number): void => {
    addKey(searchKey(name), placeIndex, NAME_START);
    if (!WORD_BREAK.test(name)) return;
    const words = name.split(WORD_BREAK);
    for (let word = 1; word < words.length; word++) addKey(searchKey(words.slice(word).join('')), placeIndex, 0);
  };

  for (let placeIndex = 0; placeIndex < placeCount; placeIndex++) {
    firstKeyOfPlace = keys.length;
    placeFirstKeys[placeIndex] = firstKeyOfPlace;
    if (koreanNames[placeIndex] !== '') {
      for (const name of koreanNames[placeIndex].split('|')) {
        addName(name, placeIndex);
        addKey(initialConsonants(name), placeIndex, NAME_START | INITIALS);
      }
    }
    if (latinNames[placeIndex] !== '') {
      for (const name of latinNames[placeIndex].split('|')) addName(name, placeIndex);
    }
    addKey(searchKey(codes[placeIndex]), placeIndex, NAME_START);
    if (data.kinds[placeIndex] === 'n') countryPlaces.set(data.country[placeIndex], placeIndex);
  }
  haystackOffsets.push(haystack.length);
  placeFirstKeys[placeCount] = keys.length;

  const countryNamer = new CountryNamer();
  const englishCountryNames = new Array<string | undefined>(data.countryCodes.length);
  const englishCountryName = (countryIndex: number): string => {
    let name = englishCountryNames[countryIndex];
    if (name === undefined) {
      const code = data.countryCodes[countryIndex];
      const countryPlace = countryPlaces.get(countryIndex);
      name = (code && countryNamer.nameIn(intlLocale('en'), code))
        || (countryPlace === undefined ? data.countryNames[countryIndex] : latinNames[countryPlace].split('|', 1)[0]);
      englishCountryNames[countryIndex] = name;
    }
    return name;
  };

  const places = { en: new Array<Place | undefined>(placeCount), ko: new Array<Place | undefined>(placeCount) };
  const placeIndexes = new WeakMap<Place, number>();
  const placeAt = (placeIndex: number, language: Language): Place => {
    let place = places[language][placeIndex];
    if (!place) {
      const kind = KINDS[data.kinds[placeIndex]];
      const code = codes[placeIndex];
      const countryIndex = data.country[placeIndex];
      const countryName = language === 'ko' ? data.countryNames[countryIndex] : englishCountryName(countryIndex);
      // Korean: the Korean display name when there is one, else the English name. English: countries as the runtime names them.
      const ownName = ((language === 'ko' && koreanNames[placeIndex]) || latinNames[placeIndex]).split('|', 1)[0];
      const baseName = kind === 'country' && language === 'en' ? countryName : ownName;
      const name = code ? `${baseName} (${code})` : baseName;
      const region = regions.get(placeIndex)?.[language];
      place = {
        name,
        label: kind === 'country' ? name : `${name} · ${region ? `${region}, ` : ''}${countryName}`,
        lngLat: [data.longitude[placeIndex] / 10_000, data.latitude[placeIndex] / 10_000],
        countryCode: data.countryCodes[countryIndex] || undefined,
        countryName,
        kind,
        hub: HUBS[data.kinds[placeIndex]],
        source: 'local',
        importance: data.importance[placeIndex] / 10,
      };
      places[language][placeIndex] = place;
      placeIndexes.set(place, placeIndex);
    }
    return place;
  };

  // Scratch space reused by every search: nothing proportional to the index is allocated per query.
  const exact = new Int32Array(MAXIMUM_RESULTS);
  const namePrefix = new Int32Array(MAXIMUM_RESULTS);
  const wordPrefix = new Int32Array(MAXIMUM_RESULTS);
  const chosen = new Int32Array(MAXIMUM_RESULTS);
  const chosenInSearch = new Uint32Array(placeCount);
  let searchNumber = 0;

  /** The key whose text covers `offset` of the haystack. */
  const haystackKeyAt = (offset: number): number => {
    let low = 0;
    let high = haystackPlaces.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (haystackOffsets[middle] <= offset) low = middle;
      else high = middle - 1;
    }
    return low;
  };

  const search = (query: string, requestedLimit: number, language: Language): Place[] => {
    const key = searchKey(query);
    const limit = Math.min(Math.floor(requestedLimit), MAXIMUM_RESULTS);
    if (key === '' || !(limit > 0)) return [];
    if (++searchNumber === 0xffffffff) {
      chosenInSearch.fill(0);
      searchNumber = 1;
    }
    let exactCount = 0;
    let namePrefixCount = 0;
    let wordPrefixCount = 0;
    let chosenCount = 0;
    const choose = (placeIndex: number): void => {
      if (chosenCount === limit || chosenInSearch[placeIndex] === searchNumber) return;
      chosenInSearch[placeIndex] = searchNumber;
      chosen[chosenCount++] = placeIndex;
    };

    // Ports rank below cities; a query naming a port takes a first pass over the ports alone, which puts them first in every tier.
    const portsFirst = PORT_QUERY.test(query);
    const bucket = key.length === 1 ? bucketsByFirstCharacter.get(key) : bucketsByFirstTwoCharacters.get(key.slice(0, 2));
    if (bucket) {
      // A bucket holds exactly the keys with its one or two characters in front: only longer queries need comparing.
      const compare = key.length > 2;
      for (let pass = portsFirst ? 0 : 1; pass < 2; pass++) {
        for (let index = 0; index < bucket.length; index++) {
          const keyIndex = bucket[index];
          const candidate = keys[keyIndex];
          if (compare && !candidate.startsWith(key)) continue;
          const placeIndex = keyPlaces[keyIndex];
          if (portsFirst && (pass === 0) !== (data.kinds[placeIndex] === 'p')) continue;
          const flags = keyFlags[keyIndex];
          if (flags === NAME_START && candidate.length === key.length) {
            if (exactCount < limit && (exactCount === 0 || exact[exactCount - 1] !== placeIndex)) exact[exactCount++] = placeIndex;
          } else if (flags & NAME_START) {
            if (namePrefixCount < limit && (namePrefixCount === 0 || namePrefix[namePrefixCount - 1] !== placeIndex)) namePrefix[namePrefixCount++] = placeIndex;
          } else if (wordPrefixCount < limit && (wordPrefixCount === 0 || wordPrefix[wordPrefixCount - 1] !== placeIndex)) wordPrefix[wordPrefixCount++] = placeIndex;
        }
      }
    }
    for (let index = 0; index < exactCount; index++) choose(exact[index]);
    for (let index = 0; index < namePrefixCount; index++) choose(namePrefix[index]);
    for (let index = 0; index < wordPrefixCount; index++) choose(wordPrefix[index]);

    // Several words, each the start of a word of the place's names, in any order: "jeju airport", "busan ferry", "공항 제주".
    // The longest word picks the bucket; every word is then looked for among that place's own keys.
    const trimmed = query.trim();
    if (chosenCount < limit && WORD_BREAK.test(trimmed)) {
      const tokens = trimmed.split(WORD_BREAK).map(searchKey).filter((token) => token !== '');
      let lead = '';
      for (const token of tokens) if (token.length > lead.length) lead = token;
      const leadBucket = lead.length === 1 ? bucketsByFirstCharacter.get(lead) : bucketsByFirstTwoCharacters.get(lead.slice(0, 2));
      for (let pass = portsFirst ? 0 : 1; leadBucket && tokens.length >= 2 && pass < 2; pass++) {
        let lastPlace = -1;
        for (let index = 0; index < leadBucket.length && chosenCount < limit; index++) {
          const keyIndex: number = leadBucket[index];
          const placeIndex = keyPlaces[keyIndex];
          if (placeIndex === lastPlace || chosenInSearch[placeIndex] === searchNumber || keyFlags[keyIndex] & INITIALS || !keys[keyIndex].startsWith(lead)) continue;
          if (portsFirst && (pass === 0) !== (data.kinds[placeIndex] === 'p')) continue;
          lastPlace = placeIndex;
          let unmatched = tokens.length;
          for (const token of tokens) {
            let found = false;
            for (let other = placeFirstKeys[placeIndex]; other < placeFirstKeys[placeIndex + 1] && !found; other++) {
              found = (keyFlags[other] & INITIALS) === 0 && keys[other].startsWith(token);
            }
            if (!found) break;
            unmatched--;
          }
          if (unmatched === 0) choose(placeIndex);
        }
      }
    }

    // Initial consonants say nothing about the inside of a name ("ㄷㅋ" is not part of "…ㄷㅋ…").
    const literal = !isConsonantKey(key);
    // Inside a name only whole syllables count: "오사" is not in 바오산, and a syllable still being typed ("도ㅋ") is anyone's guess.
    if (chosenCount < limit && key.length >= MINIMUM_SUBSTRING_KEY_LENGTH && literal && !UNFINISHED_SYLLABLE.test(query)) {
      const substringLimit = Math.min(limit, chosenCount + MAXIMUM_SUBSTRING_RESULTS);
      const endsInHangul = isJamo(key.charCodeAt(key.length - 1));
      for (let found = haystack.indexOf(key); found !== -1 && chosenCount < substringLimit; ) {
        const haystackKey = haystackKeyAt(found);
        const nextKeyOffset = haystackOffsets[haystackKey + 1];
        const end = found + key.length;
        // The syllable is whole when the name ends there or a new syllable (consonant, then vowel) begins.
        const wholeSyllables = !endsInHangul || end === nextKeyOffset || (end + 1 < nextKeyOffset && isVowel(haystack.charCodeAt(end + 1)) && !isVowel(haystack.charCodeAt(end)));
        // "포항" is inside 후포항 and 장승포항: ports turn up inside a name only for a query that names a port.
        if (wholeSyllables && (portsFirst || data.kinds[haystackPlaces[haystackKey]] !== 'p')) choose(haystackPlaces[haystackKey]);
        found = haystack.indexOf(key, wholeSyllables ? nextKeyOffset : found + 1);
      }
    }

    if (chosenCount === 0 && key.length >= MINIMUM_TYPO_KEY_LENGTH && literal) {
      // The first key pressed is taken as right, which leaves one bucket to look through.
      const candidates = bucketsByFirstCharacter.get(key[0]);
      const typoLimit = Math.min(limit, MAXIMUM_TYPO_RESULTS);
      for (let index = 0; candidates && index < candidates.length && chosenCount < typoLimit; index++) {
        const keyIndex = candidates[index];
        if (keyFlags[keyIndex] === NAME_START && isOneSlipFromPrefix(key, keys[keyIndex])) choose(keyPlaces[keyIndex]);
      }
    }

    const results = new Array<Place>(chosenCount);
    for (let index = 0; index < chosenCount; index++) results[index] = placeAt(chosen[index], language);
    return results;
  };

  const nameKeys = (place: Place): string[] | null => {
    const placeIndex = placeIndexes.get(place);
    if (placeIndex === undefined) return null;
    const names = [...(koreanNames[placeIndex] ? koreanNames[placeIndex].split('|') : []), ...(latinNames[placeIndex] ? latinNames[placeIndex].split('|') : [])];
    return names.map(searchKey);
  };

  return { search, nameKeys };
}
