// Builds src/services/gazetteer/places.json: the offline place index (cities, airports, ports, countries) searched while typing.
// Sources: Natural Earth (public domain) plus the hand-kept additions in gazetteer-extras.mjs.
// Usage: node scripts/build-gazetteer.mjs   (downloads are kept in node_modules/.cache/mapreel-gazetteer; GAZETTEER_CACHE overrides)
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import {
  AIRPORT_ALIASES,
  CITY_ALIASES,
  COUNTRY_ALIASES,
  COUNTRY_NAMES,
  EXTRA_AIRPORTS,
  EXTRA_PLACES,
  EXTRA_PORTS,
  POPULAR_CITIES,
  POPULAR_COUNTRIES,
  TOP_CITIES,
} from './gazetteer-extras.mjs';

const SOURCE_BASE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/';
const CACHE_DIRECTORY = process.env.GAZETTEER_CACHE ?? fileURLToPath(new URL('../node_modules/.cache/mapreel-gazetteer/', import.meta.url));
const OUTPUT_FILE = fileURLToPath(new URL('../src/services/gazetteer/places.json', import.meta.url));

const HANGUL = /[\uac00-\ud7a3]/;
const CAPITAL_RANK_BONUS = 0.3;
/** People look for cities far more often than for countries: a country ranks like a city a third its size, unless it is a popular destination. */
const COUNTRY_RANK_PENALTY = 0.5;
const POPULAR_RANK_BONUS = 1.5;
const TOP_RANK_BONUS = 2.5;
/** The largest of several namesakes in a country needs no region when it is this many times the size of the next. */
const CLEARLY_LARGEST = 3;
/** Two Natural Earth rows this close with the same name are one city listed twice. */
const SAME_CITY_KM = 30;
/** An addition this close to a Natural Earth city of the same name only adds its spellings to that city. */
const SAME_PLACE_KM = 25;
/** Ports rank below every city (whose importance is at least log10(500) ≈ 2.7), so a city leads the ports named after it. */
const PORT_RANK = 2.5;
const PORT_IMPORTANCE = 4.5;

async function loadSource(fileName) {
  const cached = `${CACHE_DIRECTORY}/${fileName}`;
  try {
    return JSON.parse(await readFile(cached, 'utf8'));
  } catch {
    const response = await fetch(SOURCE_BASE + fileName);
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${fileName}`);
    const body = await response.text();
    await mkdir(CACHE_DIRECTORY, { recursive: true });
    await writeFile(cached, body);
    return JSON.parse(body);
  }
}

const foldLatin = (text) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
const clean = (text) => (text ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
const roundCoordinate = (degrees) => Math.round(degrees * 10_000);
const tenths = (value) => Math.round(value * 10);

function distanceKm(from, to) {
  const toRadians = Math.PI / 180;
  const latitudeDelta = (to[1] - from[1]) * toRadians;
  const longitudeDelta = (to[0] - from[0]) * toRadians;
  const haversine = Math.sin(latitudeDelta / 2) ** 2 + Math.cos(from[1] * toRadians) * Math.cos(to[1] * toRadians) * Math.sin(longitudeDelta / 2) ** 2;
  return 12_742 * Math.asin(Math.sqrt(haversine));
}

/** Keeps the first spelling of each distinct name; `fold` decides what counts as the same name. */
function distinctNames(names, fold) {
  const kept = [];
  const seen = new Set();
  for (const name of names.map(clean)) {
    const key = fold(name);
    if (name === '' || key === '' || seen.has(key)) continue;
    seen.add(key);
    kept.push(name);
  }
  return kept;
}
const distinctKorean = (names) => distinctNames(names, (name) => name.replace(/\s/g, ''));
const distinctLatin = (names) => distinctNames(names, foldLatin);

/** "부산광역시" → "부산", "교토시" → "교토": the name people say and type. The official form stays searchable as an alias. */
function koreanDisplayName(official, countryCode, englishName) {
  const name = clean(official);
  if (countryCode === 'JP' && name === '도쿄도') return '도쿄';
  if (/ 시$/.test(name) && name.length >= 4) return name.slice(0, -2);
  if (countryCode === 'KR' || countryCode === 'KP') {
    const metropolitan = name.match(/^(.+?)(특별자치시|특별자치도|특별시|광역시|직할시)$/);
    if (metropolitan) return metropolitan[1];
    if (/[시군]$/.test(name) && name.length >= 3) return name.slice(0, -1);
    return name;
  }
  if (['JP', 'CN', 'TW', 'VN'].includes(countryCode) && name.endsWith('시') && name.length >= 3) {
    // "우시" (Wuxi) and "아카시" (Akashi) end in a 시 of their own; only a doubled one carries the city suffix.
    const ownSyllable = countryCode === 'JP' ? /shi$/i : countryCode === 'CN' ? /xi$/i : null;
    if (ownSyllable?.test(foldLatin(englishName)) && !name.endsWith('시시')) return name;
    return name.slice(0, -1);
  }
  return name;
}

function pointInRing(point, ring) {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const [x, y] = ring[index];
    const [previousX, previousY] = ring[previous];
    if (y > point[1] !== previousY > point[1] && point[0] < ((previousX - x) * (point[1] - y)) / (previousY - y) + x) inside = !inside;
  }
  return inside;
}

function pointInGeometry(point, geometry) {
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  return polygons.some((rings) => pointInRing(point, rings[0]) && !rings.slice(1).some((hole) => pointInRing(point, hole)));
}

// ── Countries ────────────────────────────────────────────────────────────────────────────────────────────────────────
const koreanRegionNames = new Intl.DisplayNames('ko', { type: 'region' });
const shortKoreanRegionNames = new Intl.DisplayNames('ko', { type: 'region', style: 'short' });

function koreanCountryName(code, fallback) {
  if (COUNTRY_NAMES[code]) return COUNTRY_NAMES[code];
  const name = koreanRegionNames.of(code);
  if (!name || name === code) return fallback;
  // "홍콩(중국 특별행정구)" reads badly next to a city name.
  return name.includes('(') ? shortKoreanRegionNames.of(code) : name;
}

// Largest first: a dependency sharing its sovereign's code (Australia's island territories) then never stands in for the country.
const countryFeatures = (await loadSource('ne_50m_admin_0_countries.geojson')).features.sort((first, second) => second.properties.POP_EST - first.properties.POP_EST);
/** ISO code → country; territories without an ISO code are keyed by their Natural Earth A3 code. */
const countries = new Map();
const countryByA3 = new Map();
const countryShapes = [];
for (const feature of countryFeatures) {
  const properties = feature.properties;
  const isoCode = /^[A-Z]{2}$/.test(properties.ISO_A2_EH) ? properties.ISO_A2_EH : '';
  const key = isoCode || properties.ADM0_A3;
  let country = countries.get(key);
  if (!country) {
    const koreanName = isoCode ? koreanCountryName(isoCode, clean(properties.NAME_KO)) : clean(properties.NAME_KO);
    const aliases = COUNTRY_ALIASES[isoCode] ?? [];
    country = {
      key,
      code: isoCode,
      name: koreanName,
      korean: distinctKorean([
        koreanName,
        properties.NAME_KO,
        isoCode ? koreanRegionNames.of(isoCode) : '',
        isoCode ? shortKoreanRegionNames.of(isoCode) : '',
        ...aliases.filter((alias) => HANGUL.test(alias)),
      ]),
      latin: distinctLatin([properties.NAME_EN, properties.NAME, properties.NAME_LONG, ...aliases.filter((alias) => !HANGUL.test(alias))]),
      lngLat: [properties.LABEL_X, properties.LABEL_Y],
      population: properties.POP_EST,
      listed: isoCode !== '' && properties.POP_EST > 0,
    };
    countries.set(key, country);
  }
  countryByA3.set(properties.ADM0_A3, country);
  countryShapes.push({ geometry: feature.geometry, country });
}
const unknownCountryAliases = [...Object.keys(COUNTRY_ALIASES), ...Object.keys(COUNTRY_NAMES)].filter((code) => !countries.has(code));
if (unknownCountryAliases.length > 0) throw new Error(`COUNTRY_ALIASES/COUNTRY_NAMES without a country: ${unknownCountryAliases.join(', ')}`);

/** Small territories Natural Earth's 1:50m countries leave out still need a name for their cities. */
function countryFor(code, a3) {
  if (/^[A-Z]{2}$/.test(code)) {
    let country = countries.get(code);
    if (!country) {
      country = { key: code, code, name: koreanCountryName(code, code), korean: [], latin: [], lngLat: [0, 0], population: 0, listed: false };
      countries.set(code, country);
    }
    return country;
  }
  const country = countryByA3.get(a3);
  if (!country) throw new Error(`No country for ${code}/${a3}`);
  return country;
}

/** The country whose outline contains the point, else the one whose coast is nearest (airports on reclaimed land and small islands). */
function countryAt(lngLat) {
  const containing = countryShapes.find((shape) => pointInGeometry(lngLat, shape.geometry));
  if (containing) return containing.country;
  let nearest = null;
  let nearestKm = Infinity;
  for (const shape of countryShapes) {
    const polygons = shape.geometry.type === 'Polygon' ? [shape.geometry.coordinates] : shape.geometry.coordinates;
    for (const rings of polygons) {
      for (const vertex of rings[0]) {
        const km = distanceKm(vertex, lngLat);
        if (km < nearestKm) [nearest, nearestKm] = [shape.country, km];
      }
    }
  }
  return nearest;
}

// ── Cities ───────────────────────────────────────────────────────────────────────────────────────────────────────────
const cities = [];
const citiesByName = new Map();
for (const feature of (await loadSource('ne_10m_populated_places.geojson')).features) {
  const properties = feature.properties;
  const country = countryFor(properties.ISO_A2, properties.ADM0_A3);
  const english = clean(properties.NAME_EN) || clean(properties.NAME);
  const official = HANGUL.test(properties.NAME_KO ?? '') ? clean(properties.NAME_KO) : '';
  const lngLat = [feature.geometry.coordinates[0], feature.geometry.coordinates[1]];
  const population = Math.max(properties.POP_MAX ?? 0, 0);
  const nameKey = `${country.key}|${foldLatin(english)}`;
  const sameName = citiesByName.get(nameKey) ?? [];
  citiesByName.set(nameKey, sameName);
  const duplicate = sameName.find((city) => distanceKm(city.lngLat, lngLat) < SAME_CITY_KM);
  if (duplicate) {
    if (population > duplicate.population) Object.assign(duplicate, { lngLat, population });
    continue;
  }
  const city = {
    kind: 'c',
    country,
    korean: official ? distinctKorean([koreanDisplayName(official, country.code, english), official]) : [],
    latin: distinctLatin([english, properties.NAME, properties.NAMEASCII, ...(properties.NAMEALT ?? '').split('|'), properties.NAMEPAR]),
    lngLat,
    population,
    region: clean(properties.ADM1NAME),
    capital: properties.FEATURECLA === 'Admin-0 capital',
    rankBonus: 0,
    code: '',
  };
  cities.push(city);
  sameName.push(city);
}

const unmatchedAliases = [];
for (const [key, aliases] of Object.entries(CITY_ALIASES)) {
  const [name, code] = key.split('|');
  // Of several cities sharing the name in one country, the largest is the one people mean.
  const city = cities.filter((candidate) => candidate.country.code === code && candidate.korean[0] === name).sort((first, second) => second.population - first.population)[0];
  if (!city) {
    unmatchedAliases.push(key);
    continue;
  }
  // A leading "=" replaces the display name instead of adding an alias.
  const display = aliases.filter((alias) => alias.startsWith('=')).map((alias) => alias.slice(1));
  const added = aliases.filter((alias) => !alias.startsWith('='));
  city.korean = distinctKorean([...display, ...city.korean, ...added.filter((alias) => HANGUL.test(alias))]);
  city.latin = distinctLatin([...city.latin, ...added.filter((alias) => !HANGUL.test(alias))]);
}
if (unmatchedAliases.length > 0) throw new Error(`CITY_ALIASES without a Natural Earth city: ${unmatchedAliases.join(', ')}`);

for (const extra of EXTRA_PLACES) {
  const country = countryFor(extra.country, '');
  const names = new Set([...extra.korean.map((name) => name.replace(/\s/g, '')), ...extra.latin.map(foldLatin)]);
  const existing = cities.find(
    (city) =>
      city.country === country &&
      distanceKm(city.lngLat, extra.lngLat) < SAME_PLACE_KM &&
      (city.korean.some((name) => names.has(name.replace(/\s/g, ''))) || city.latin.some((name) => names.has(foldLatin(name)))),
  );
  if (existing) {
    existing.korean = distinctKorean([extra.korean[0], ...existing.korean, ...extra.korean]);
    existing.latin = distinctLatin([...existing.latin, ...extra.latin]);
    continue;
  }
  cities.push({
    kind: 'c',
    country,
    korean: distinctKorean(extra.korean),
    latin: distinctLatin(extra.latin),
    lngLat: extra.lngLat,
    population: extra.population,
    region: extra.region,
    koreanRegion: extra.koreanRegion,
    capital: false,
    rankBonus: 0,
    code: '',
  });
}

const missingPopular = [];
for (const [entries, bonus] of [[POPULAR_CITIES, POPULAR_RANK_BONUS], [TOP_CITIES, TOP_RANK_BONUS]]) {
  for (const entry of entries) {
    const [name, code] = entry.split('|');
    // Of several cities sharing the name in one country, the largest is the destination meant.
    const largest = cities.filter((city) => city.country.code === code && city.korean.includes(name)).sort((first, second) => second.population - first.population)[0];
    if (largest) largest.rankBonus = bonus;
    else missingPopular.push(entry);
  }
}
if (missingPopular.length > 0) throw new Error(`TOP_CITIES/POPULAR_CITIES without a place: ${missingPopular.join(', ')}`);

// Same name twice in one country: the region tells them apart in the result list.
const namesakes = new Map();
for (const city of cities) {
  const key = `${city.korean[0] ?? city.latin[0]}|${city.country.key}`;
  namesakes.set(key, [...(namesakes.get(key) ?? []), city]);
}
for (const group of namesakes.values()) {
  group.sort((first, second) => second.population - first.population);
  if (group.length === 1 || group[0].population >= CLEARLY_LARGEST * group[1].population) group[0].region = '';
}

// ── Airports ─────────────────────────────────────────────────────────────────────────────────────────────────────────
/** "인천국제공항" is also asked for as "인천공항". */
const withoutInternational = (name) => name.replace(/\s*국제\s*공항/, ' 공항');

const airports = [];
const airportCodes = new Set();
for (const feature of (await loadSource('ne_10m_airports.geojson')).features) {
  const properties = feature.properties;
  const code = clean(properties.iata_code).toUpperCase();
  if (!/^[A-Z0-9]{3}$/.test(code) || airportCodes.has(code) || properties.type === 'spaceport') continue;
  airportCodes.add(code);
  const lngLat = [feature.geometry.coordinates[0], feature.geometry.coordinates[1]];
  const country = countryAt(lngLat);
  const korean = HANGUL.test(properties.name_ko ?? '') ? clean(properties.name_ko) : '';
  const aliases = AIRPORT_ALIASES[code] ?? [];
  airports.push({
    kind: 'a',
    country,
    korean: distinctKorean([korean, korean && withoutInternational(korean), ...aliases.filter((alias) => HANGUL.test(alias))].filter(Boolean)),
    latin: distinctLatin([properties.name_en || `${clean(properties.name)} Airport`, properties.name, ...aliases.filter((alias) => !HANGUL.test(alias))]),
    lngLat,
    major: /major/.test(properties.type),
    scaleRank: properties.scalerank ?? 9,
    region: '',
    code,
  });
}
for (const extra of EXTRA_AIRPORTS) {
  if (airportCodes.has(extra.code)) throw new Error(`EXTRA_AIRPORTS repeats ${extra.code}`);
  airportCodes.add(extra.code);
  airports.push({
    kind: 'a',
    country: countryFor(extra.country, ''),
    korean: distinctKorean([extra.korean[0], withoutInternational(extra.korean[0]), ...extra.korean.slice(1)]),
    latin: distinctLatin(extra.latin),
    lngLat: extra.lngLat,
    major: true,
    scaleRank: 5,
    region: '',
    code: extra.code,
  });
}
const unusedAirportAliases = Object.keys(AIRPORT_ALIASES).filter((code) => !airportCodes.has(code));
if (unusedAirportAliases.length > 0) throw new Error(`AIRPORT_ALIASES without an airport: ${unusedAirportAliases.join(', ')}`);

// ── Ports ────────────────────────────────────────────────────────────────────────────────────────────────────────────
const ports = [];
for (const extra of EXTRA_PORTS) {
  const country = countryFor(extra.country, '');
  // A quay on another country's land is a swapped or mistyped coordinate (one in the water is fine: outlines are coarse).
  const landOf = countryShapes.find((shape) => pointInGeometry(extra.lngLat, shape.geometry))?.country;
  if (landOf && landOf !== country) throw new Error(`EXTRA_PORTS: ${extra.latin[0]} lies in ${landOf.key}, not ${extra.country}`);
  ports.push({
    kind: 'p',
    country,
    korean: distinctKorean(extra.korean),
    latin: distinctLatin(extra.latin),
    lngLat: extra.lngLat,
    region: extra.region,
    koreanRegion: extra.koreanRegion,
    code: '',
  });
}

// ── Ranking and output ───────────────────────────────────────────────────────────────────────────────────────────────
const places = [];
for (const city of cities) {
  // A common scale for every kind and for remote results: about log10 of the population.
  const importance = Math.log10(Math.max(city.population, 500));
  places.push({ ...city, importance, rank: importance + (city.capital ? CAPITAL_RANK_BONUS : 0) + city.rankBonus });
}
for (const airport of airports) {
  const importance = airport.major ? 5 : 4.5;
  places.push({ ...airport, importance, rank: importance - airport.scaleRank * 0.02 });
}
for (const port of ports) places.push({ ...port, importance: PORT_IMPORTANCE, rank: PORT_RANK });
const unknownPopularCountries = POPULAR_COUNTRIES.filter((code) => !countries.get(code)?.listed);
if (unknownPopularCountries.length > 0) throw new Error(`POPULAR_COUNTRIES without a country: ${unknownPopularCountries.join(', ')}`);
for (const country of countries.values()) {
  if (!country.listed) continue;
  const importance = Math.min(Math.max(Math.log10(country.population), 5), 9.2);
  const rank = importance - COUNTRY_RANK_PENALTY + (POPULAR_COUNTRIES.includes(country.code) ? POPULAR_RANK_BONUS : 0);
  places.push({ kind: 'n', country, korean: country.korean, latin: country.latin, lngLat: country.lngLat, region: '', code: '', importance, rank });
}

// Best first: the search keeps this order within each match tier, so it never sorts at query time.
places.sort((first, second) => second.rank - first.rank || (first.latin[0] ?? '').localeCompare(second.latin[0] ?? '', 'en') || first.lngLat[0] - second.lngLat[0]);

const usedCountries = [...new Set(places.map((place) => place.country))];
const countryIndex = new Map(usedCountries.map((country, index) => [country, index]));
const withRegion = places.map((place, index) => [place, index]).filter(([place]) => place.region);

for (const place of places) {
  if ([...place.korean, ...place.latin, place.region, place.koreanRegion ?? ''].some((name) => /[|\n]/.test(name))) throw new Error(`Separator inside a name of ${place.latin[0]}`);
  if (place.korean.length + place.latin.length === 0) throw new Error(`Place without a name at ${place.lngLat}`);
}

const data = {
  countryCodes: usedCountries.map((country) => country.code),
  countryNames: usedCountries.map((country) => country.name),
  kinds: places.map((place) => place.kind).join(''),
  korean: places.map((place) => place.korean.join('|')).join('\n'),
  latin: places.map((place) => place.latin.join('|')).join('\n'),
  codes: places.map((place) => place.code).join('\n'),
  country: places.map((place) => countryIndex.get(place.country)),
  longitude: places.map((place) => roundCoordinate(place.lngLat[0])),
  latitude: places.map((place) => roundCoordinate(place.lngLat[1])),
  importance: places.map((place) => tenths(place.importance)),
  regionPlaces: withRegion.map(([, index]) => index),
  regionNames: withRegion.map(([place]) => place.region),
  koreanRegionNames: withRegion.map(([place]) => place.koreanRegion ?? ''),
};

const json = JSON.stringify(data);
await writeFile(OUTPUT_FILE, `${json}\n`);
const count = (kind) => places.filter((place) => place.kind === kind).length;
process.stdout.write(
  `${places.length} places (${count('c')} cities, ${count('a')} airports, ${count('p')} ports, ${count('n')} countries), ` +
    `${(Buffer.byteLength(json) / 1024).toFixed(1)} KB raw, ${(gzipSync(json, { level: 9 }).length / 1024).toFixed(1)} KB gzip → ${OUTPUT_FILE}\n`,
);
