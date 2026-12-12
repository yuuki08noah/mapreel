import { defineMessages } from '../../../i18n';

/** Kinds of place a result can be, as the grey line under its name says them. */
export type PlaceKind =
  | 'city'
  | 'village'
  | 'neighborhood'
  | 'region'
  | 'country'
  | 'airport'
  | 'port'
  | 'station'
  | 'island'
  | 'mountain'
  | 'beach'
  | 'park'
  | 'attraction'
  | 'lodging'
  | 'restaurant'
  | 'cafe';

/** One-tap starting points shown before anything is typed; coordinates live in suggestedPlaces.ts. */
export type SuggestedCity = 'seoul' | 'jeju' | 'tokyo' | 'osaka' | 'fukuoka' | 'bangkok' | 'danang' | 'paris';

const en = {
  placeholder: 'Search cities, airports, sights',
  searchPlaces: 'Search places',
  searching: 'Searching',
  results: 'Search results',
  searchFailed: 'Couldn’t search. Check your connection.',
  noMatches: 'No places found. Try another name.',
  addWhenFoundNote: 'Will add it as soon as it’s found.',
  addWhenFound: 'Will add it as soon as it’s found',
  findingMore: 'Finding more',
  finding: 'Searching',
  added: (name: string) => `Added ${name}`,
  addPlace: (name: string, subtitle: string) => (subtitle ? `Add ${name}, ${subtitle}` : `Add ${name}`),
  closeSearch: 'Close search',
  clear: 'Clear',
  done: 'Done',
  stopsSoFar: 'Stops added so far',
  removeStop: (name: string) => `Remove ${name}`,
  recent: 'Recent',
  popular: 'Popular',
  kinds: {
    city: 'City',
    village: 'Village',
    neighborhood: 'Neighborhood',
    region: 'Region',
    country: 'Country',
    airport: 'Airport',
    port: 'Port',
    station: 'Station',
    island: 'Island',
    mountain: 'Mountain',
    beach: 'Beach',
    park: 'Park',
    attraction: 'Attraction',
    lodging: 'Lodging',
    restaurant: 'Restaurant',
    cafe: 'Café',
  } satisfies Record<PlaceKind, string>,
  suggestedCities: {
    seoul: { name: 'Seoul', country: 'South Korea' },
    jeju: { name: 'Jeju', country: 'South Korea' },
    tokyo: { name: 'Tokyo', country: 'Japan' },
    osaka: { name: 'Osaka', country: 'Japan' },
    fukuoka: { name: 'Fukuoka', country: 'Japan' },
    bangkok: { name: 'Bangkok', country: 'Thailand' },
    danang: { name: 'Da Nang', country: 'Vietnam' },
    paris: { name: 'Paris', country: 'France' },
  } satisfies Record<SuggestedCity, { name: string; country: string }>,
};

export const searchMessages = defineMessages<typeof en>({
  en,
  ko: {
    placeholder: '도시, 공항, 명소 검색',
    searchPlaces: '장소 검색',
    searching: '검색 중',
    results: '검색 결과',
    searchFailed: '검색하지 못했어요. 연결 상태를 확인해 주세요.',
    noMatches: '찾는 장소가 없어요. 다른 이름으로 검색해 보세요.',
    addWhenFoundNote: '찾는 대로 바로 넣을게요.',
    addWhenFound: '찾는 대로 바로 넣을게요',
    findingMore: '더 찾는 중',
    finding: '찾는 중',
    added: (name) => `${name} 추가했어요`,
    addPlace: (name, subtitle) => (subtitle ? `${name}, ${subtitle} 추가` : `${name} 추가`),
    closeSearch: '검색 닫기',
    clear: '지우기',
    done: '완료',
    stopsSoFar: '지금까지 넣은 장소',
    removeStop: (name) => `${name} 빼기`,
    recent: '최근 검색',
    popular: '많이 찾는 곳',
    kinds: {
      city: '도시',
      village: '마을',
      neighborhood: '동네',
      region: '지역',
      country: '나라',
      airport: '공항',
      port: '항구',
      station: '역',
      island: '섬',
      mountain: '산',
      beach: '해변',
      park: '공원',
      attraction: '명소',
      lodging: '숙소',
      restaurant: '식당',
      cafe: '카페',
    },
    suggestedCities: {
      seoul: { name: '서울', country: '대한민국' },
      jeju: { name: '제주', country: '대한민국' },
      tokyo: { name: '도쿄', country: '일본' },
      osaka: { name: '오사카', country: '일본' },
      fukuoka: { name: '후쿠오카', country: '일본' },
      bangkok: { name: '방콕', country: '태국' },
      danang: { name: '다낭', country: '베트남' },
      paris: { name: '파리', country: '프랑스' },
    },
  },
});
