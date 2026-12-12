import { describe, expect, it } from 'vitest';
import { isGazetteerReady, localPlaceNameKeys, preloadGazetteer, searchLocalPlaces } from './index';
import { initialConsonants, isConsonantKey, searchKey } from './normalize';

const searchInKorean = (query: string, limit?: number) => searchLocalPlaces(query, limit, 'ko');
const names = (query: string, limit?: number): string[] => searchInKorean(query, limit).map((place) => place.name);

describe('searchKey', () => {
  it('folds case, diacritics, spaces and punctuation of Latin text', () => {
    expect(searchKey('São Paulo')).toBe('saopaulo');
    expect(searchKey('  sao-paulo ')).toBe('saopaulo');
    expect(searchKey('Ōsaka')).toBe('osaka');
    expect(searchKey("Xi'an")).toBe('xian');
    expect(searchKey('Straße Ærø Łódź')).toBe('strasseaerolodz');
  });

  it('spells Hangul as the keys that type it, so text still being composed is a prefix of the finished word', () => {
    expect(searchKey('도쿄')).toBe('ㄷㅗㅋㅛ');
    expect(searchKey('도ㅋ')).toBe('ㄷㅗㅋ');
    expect(searchKey('과')).toBe('ㄱㅗㅏ');
    expect(searchKey('닭ㄳ')).toBe('ㄷㅏㄹㄱㄱㅅ');
    expect(searchKey('간사이 국제공항')).toBe(searchKey('간사이국제공항'));
  });

  it('reads decomposed text like composed text', () => {
    expect(searchKey('도쿄'.normalize('NFD'))).toBe(searchKey('도쿄'));
    expect(searchKey('São'.normalize('NFD'))).toBe('sao');
  });

  it('takes the initial consonants of whole Korean names only', () => {
    expect(initialConsonants('서울특별시')).toBe('ㅅㅇㅌㅂㅅ');
    expect(initialConsonants('간사이 국제공항')).toBe('ㄱㅅㅇㄱㅈㄱㅎ');
    expect(initialConsonants('빈')).toBe('');
    expect(initialConsonants('워싱턴 D.C.')).toBe('');
    expect(isConsonantKey(searchKey('ㄷㅋ'))).toBe(true);
    expect(isConsonantKey(searchKey('도ㅋ'))).toBe(false);
  });
});

describe('searchLocalPlaces', () => {
  it('answers nothing until the index is loaded', async () => {
    expect(isGazetteerReady()).toBe(false);
    expect(searchLocalPlaces('서울')).toEqual([]);
    await Promise.all([preloadGazetteer(), preloadGazetteer()]);
    expect(isGazetteerReady()).toBe(true);
    expect(names('서울')[0]).toBe('서울');
  });

  it('describes a city, an airport and a country', () => {
    const [osaka] = searchInKorean('오사카');
    expect(osaka).toMatchObject({ name: '오사카', label: '오사카 · 일본', countryCode: 'JP', countryName: '일본', kind: 'city', source: 'local' });
    expect(osaka.lngLat[0]).toBeCloseTo(135.5, 1);
    expect(osaka.lngLat[1]).toBeCloseTo(34.69, 1);
    expect(osaka.importance).toBeGreaterThan(6.5);

    expect(searchInKorean('인천국제공항')[0]).toMatchObject({ name: '인천국제공항 (ICN)', label: '인천국제공항 (ICN) · 대한민국', countryCode: 'KR', kind: 'airport', source: 'local' });
    expect(searchInKorean('일본')[0]).toMatchObject({ name: '일본', label: '일본', countryCode: 'JP', countryName: '일본', kind: 'country' });
    expect(searchInKorean('오사카')[0]).toBe(osaka);
  });

  it('names places in English unless Korean is asked for, whichever script the query is in', () => {
    for (const query of ['도쿄', 'tokyo']) {
      expect(searchLocalPlaces(query)[0]).toMatchObject({ name: 'Tokyo', label: 'Tokyo · Japan', countryName: 'Japan' });
      expect(searchInKorean(query)[0]).toMatchObject({ name: '도쿄', label: '도쿄 · 일본', countryName: '일본' });
    }
    const [osaka] = searchLocalPlaces('오사카', 8, 'en');
    expect(osaka).toMatchObject({ name: 'Osaka', label: 'Osaka · Japan', countryCode: 'JP' });
    expect(localPlaceNameKeys(osaka)).toEqual(expect.arrayContaining([searchKey('오사카'), 'osaka']));
    expect(searchLocalPlaces('icn')[0]).toMatchObject({ name: 'Incheon International Airport (ICN)', label: 'Incheon International Airport (ICN) · South Korea' });
    expect(searchLocalPlaces('일본')[0]).toMatchObject({ name: 'Japan', label: 'Japan', countryName: 'Japan', kind: 'country' });
    expect(searchLocalPlaces('미국')[0]).toMatchObject({ name: 'United States', kind: 'country' });
    expect(searchLocalPlaces('고성').map((place) => place.label)).toEqual(['Goseong · South Gyeongsang, South Korea', 'Goseong · Gangwon, South Korea']);
  });

  it('matches Hangul while a syllable is still being composed', () => {
    expect(names('도ㅋ')[0]).toBe('도쿄');
    expect(names('오사')[0]).toBe('오사카');
    expect(names('옷')).toContain('오사카');
    expect(names('피렌')).toEqual(['피렌체']);
    // The ㄴ typed after 다 belongs to the next syllable of 다낭.
    expect(names('단')).toContain('다낭');
    expect(names('후쿠옼')[0]).toBe('후쿠오카');
  });

  it('forgives one wrong key when nothing matches as typed', () => {
    expect(names('다납')[0]).toBe('다낭');
    expect(names('tokio')[0]).toBe('도쿄');
    expect(names('bacrelona')[0]).toBe('바르셀로나');
    expect(names('ㅋㅋㅋㅋ')).toEqual([]);
  });

  it('finds Korean names by their initial consonants', () => {
    expect(names('ㄷㅋ')[0]).toBe('도쿄');
    expect(names('ㅅㅇ')[0]).toBe('서울');
    expect(names('ㅎㅋㅇㅋ')[0]).toBe('후쿠오카');
  });

  it('ignores case, diacritics and spacing of Latin names', () => {
    expect(names('osaka')[0]).toBe('오사카');
    expect(names('OSAKA')[0]).toBe('오사카');
    expect(names('sao paulo')[0]).toBe('상파울루');
    expect(names('São Paulo')[0]).toBe('상파울루');
    expect(names('saopau')[0]).toBe('상파울루');
    expect(names('zurich')[0]).toBe('취리히');
    expect(names('new york')[0]).toBe('뉴욕');
  });

  it('finds airports by IATA code', () => {
    expect(names('icn')[0]).toBe('인천국제공항 (ICN)');
    expect(names('KIX')[0]).toBe('간사이 국제공항 (KIX)');
    expect(searchInKorean('cts')[0]).toMatchObject({ name: '신치토세 공항 (CTS)', kind: 'airport', countryCode: 'JP' });
    expect(names('인천공항')[0]).toBe('인천국제공항 (ICN)');
  });

  it('marks airports and passenger ports as hubs', () => {
    expect(searchInKorean('부산항')[0]).toMatchObject({ name: '부산항국제여객터미널', label: '부산항국제여객터미널 · 대한민국', countryCode: 'KR', kind: 'port', hub: 'port', source: 'local' });
    expect(searchLocalPlaces('busan port')[0]).toMatchObject({ name: 'Busan International Ferry Terminal', label: 'Busan International Ferry Terminal · South Korea', hub: 'port' });
    const [jejuPort] = searchInKorean('제주항');
    expect(jejuPort).toMatchObject({ name: '제주항', hub: 'port' });
    // On the quay, not in the middle of the city.
    expect(jejuPort.lngLat[1]).toBeGreaterThan(searchInKorean('제주')[0].lngLat[1]);
    expect(searchInKorean('인천공항')[0]).toMatchObject({ name: '인천국제공항 (ICN)', kind: 'airport', hub: 'airport' });
    expect(searchLocalPlaces('icn')[0]).toMatchObject({ kind: 'airport', hub: 'airport' });
    expect(searchInKorean('부산')[0]).toMatchObject({ name: '부산', kind: 'city', hub: undefined });
    expect(searchInKorean('이즈하라항')[0].label).toBe('이즈하라항 · 쓰시마, 일본');
  });

  it('lists ports after the cities they are named after unless the query names a port', () => {
    expect(names('제주').slice(0, 3)).toEqual(['제주', '제주국제공항 (CJU)', '제주항']);
    expect(searchLocalPlaces('dover').map((place) => [place.name, place.hub])).toEqual([['Dover', undefined], ['Dover', undefined], ['Port of Dover', 'port']]);
    expect(searchLocalPlaces('por')[0]).toMatchObject({ name: 'Portugal', hub: undefined });
    expect(searchLocalPlaces('port')[0].hub).toBe('port');
    // 포항 is a city: the ports with 포항 inside their name stay out.
    expect(names('포항')).not.toContain('후포항');
    expect(names('여객터미널')).toContain('부산항국제여객터미널');
  });

  it('matches several words in any order when each starts a word of the place, after names that start with the whole query', () => {
    for (const query of ['jeju airport', 'airport jeju', 'jeju a']) {
      expect(searchLocalPlaces(query)[0]).toMatchObject({ name: 'Jeju International Airport (CJU)', hub: 'airport' });
    }
    expect(names('제주 공항')[0]).toBe('제주국제공항 (CJU)');
    expect(names('공항 제주')[0]).toBe('제주국제공항 (CJU)');
    expect(searchLocalPlaces('busan ferry').map((place) => place.name)).toEqual(['Busan Coastal Ferry Terminal', 'Busan International Ferry Terminal']);
    expect(searchLocalPlaces('incheon port').map((place) => place.name)).toEqual(['Incheon Coastal Ferry Terminal', 'Incheon International Ferry Terminal']);
    expect(searchLocalPlaces('york new')[0].name).toBe('New York City');
    expect(searchLocalPlaces('osaka international').map((place) => place.name)).toEqual(['Osaka International Airport (ITM)', 'Osaka Port International Ferry Terminal']);
    expect(searchLocalPlaces('jeju zzz')).toEqual([]);
  });

  it('ranks exact names first, then name prefixes, word prefixes and substrings, each by prominence', () => {
    const fromSeo = names('서', 50);
    expect(fromSeo[0]).toBe('서울');
    expect(fromSeo).toContain('서귀포');
    expect(fromSeo.indexOf('서울')).toBeLessThan(fromSeo.indexOf('서귀포'));

    // An exact name beats a more prominent place that merely starts with the query.
    expect(names('나라')[0]).toBe('나라');
    const york = names('york');
    expect(york[0]).toBe('요크');
    expect(york.indexOf('요크')).toBeLessThan(york.indexOf('뉴욕'));
    const london = names('런던');
    expect(london.slice(0, 3)).toEqual(['런던', '런던', '런던']);
    expect(london.indexOf('런던 히드로 공항 (LHR)')).toBeLessThan(london.indexOf('이스트런던'));
    expect(searchInKorean('런던')[0].countryCode).toBe('GB');
    // Well-travelled places lead their first letter.
    expect(names('다')[0]).toBe('다낭');
    expect(names('일')[0]).toBe('일본');
  });

  it('matches inside a name by whole syllables only', () => {
    expect(names('수단')).toEqual(expect.arrayContaining(['수단', '남수단']));
    expect(names('오사')).not.toContain('바오산');
    expect(names('도ㅋ')).not.toContain('카파도키아');
  });

  it('shows the name people use and keeps the official one searchable', () => {
    expect(names('부산광역시')[0]).toBe('부산');
    expect(names('교토시')[0]).toBe('교토');
    expect(names('도쿄도')[0]).toBe('도쿄');
    expect(names('나트랑')[0]).toBe('나트랑');
    expect(names('nha trang')[0]).toBe('나트랑');
    expect(names('하와이')[0]).toBe('하와이');
    expect(names('한국')[0]).toBe('대한민국');
  });

  it('tells namesakes in one country apart by region', () => {
    const labels = searchInKorean('광주').map((place) => place.label);
    expect(labels).toEqual(expect.arrayContaining(['광주 · 대한민국', '광주 · 경기, 대한민국']));
    expect(searchInKorean('고성').map((place) => place.label)).toEqual(['고성 · 경남, 대한민국', '고성 · 강원, 대한민국']);
  });

  it('respects the limit and ignores queries without letters', () => {
    expect(searchLocalPlaces('s', 3)).toHaveLength(3);
    expect(searchLocalPlaces('s')).toHaveLength(8);
    expect(searchLocalPlaces('s', 0)).toEqual([]);
    expect(searchLocalPlaces('   ')).toEqual([]);
    expect(searchLocalPlaces('·-,')).toEqual([]);
  });

  it('lists every name of a place it returned, as search keys', () => {
    const [osaka] = searchInKorean('오사카');
    expect(localPlaceNameKeys(osaka)).toEqual(expect.arrayContaining([searchKey('오사카'), searchKey('오사카시'), 'osaka']));
    expect(localPlaceNameKeys({ ...osaka })).toBeNull();
  });

  it('answers a keystroke well within 2 ms', () => {
    const queries: string[] = [];
    for (const first of ['서', '도ㅋ', '오사', 'ㅅ', 'ㄷㅋ', 's', 'sa', 'san f', 'new', '파', '다납', '국제공항', 'qwertyuiop', '가나다라마바사', 'jeju airport', '제주 공항', 'a b c', 'ㅅ ㅇ']) {
      for (let length = 1; length <= first.length; length++) queries.push(first.slice(0, length));
    }
    for (const query of queries) searchLocalPlaces(query);
    const started = performance.now();
    const rounds = 20;
    for (let round = 0; round < rounds; round++) for (const query of queries) searchLocalPlaces(query);
    expect((performance.now() - started) / (rounds * queries.length)).toBeLessThan(2);
  });
});
