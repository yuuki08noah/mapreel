import { describe, expect, it } from 'vitest';
import type { Place } from '../../../services/geocode';
import { isRelatedQuery, placeKey, placeSubtitle, remoteQueryFor } from './placeText';

const place = (fields: Partial<Place> & Pick<Place, 'name' | 'label'>): Place => ({ lngLat: [139.69, 35.69], ...fields });

describe('remoteQueryFor', () => {
  it('leaves out the syllable an IME is still composing', () => {
    expect(remoteQueryFor('도ㅋ')).toBe('도');
    expect(remoteQueryFor('도쿄ㅌ')).toBe('도쿄');
    expect(remoteQueryFor('도쿄 타ㅇ')).toBe('도쿄 타');
  });

  it('asks nothing for lone consonants', () => {
    expect(remoteQueryFor('ㄷ')).toBeNull();
    expect(remoteQueryFor('ㄷㅋ')).toBeNull();
    expect(remoteQueryFor('   ')).toBeNull();
  });

  it('accepts a single Hangul syllable but not a single Latin letter', () => {
    expect(remoteQueryFor('괌')).toBe('괌');
    expect(remoteQueryFor('p')).toBeNull();
    expect(remoteQueryFor('pa')).toBe('pa');
  });

  it('collapses whitespace so retyped spaces do not start a new request', () => {
    expect(remoteQueryFor('  new   york ')).toBe('new york');
  });
});

describe('isRelatedQuery', () => {
  it('keeps results while the text continues or is deleted back', () => {
    expect(isRelatedQuery('도쿄', '도쿄타워')).toBe(true);
    expect(isRelatedQuery('도쿄타워', '도쿄')).toBe(true);
    expect(isRelatedQuery('Par', 'paris')).toBe(true);
  });

  it('drops results of a different text and of no text', () => {
    expect(isRelatedQuery('도쿄', '파리')).toBe(false);
    expect(isRelatedQuery('', '파리')).toBe(false);
  });
});

describe('placeSubtitle', () => {
  it('reads the country and kind of an offline place in the interface language', () => {
    expect(placeSubtitle(place({ name: 'Tokyo', label: 'Tokyo · Japan', countryName: 'Japan', kind: 'city' }), 'en')).toBe('Japan · City');
    expect(placeSubtitle(place({ name: 'Incheon International Airport (ICN)', label: 'Incheon International Airport (ICN) · South Korea', kind: 'airport' }), 'en')).toBe(
      'South Korea · Airport',
    );
    expect(placeSubtitle(place({ name: '도쿄', label: '도쿄 · 일본', countryName: '일본', kind: 'city' }), 'ko')).toBe('일본 · 도시');
    expect(placeSubtitle(place({ name: '인천국제공항 (ICN)', label: '인천국제공항 (ICN) · 대한민국', kind: 'airport' }), 'ko')).toBe('대한민국 · 공항');
  });

  it('keeps the region that tells two places of one name apart', () => {
    expect(placeSubtitle(place({ name: 'Florence', label: 'Florence · Alabama, United States', kind: 'city' }), 'en')).toBe('Alabama, United States · City');
  });

  it('shows only the kind when the label is just the name', () => {
    expect(placeSubtitle(place({ name: 'Japan', label: 'Japan', countryName: 'Japan', kind: 'country' }), 'en')).toBe('Country');
    expect(placeSubtitle(place({ name: '일본', label: '일본', countryName: '일본', kind: 'country' }), 'ko')).toBe('나라');
  });

  it('takes the address of a geocoded place and skips kinds it has no word for', () => {
    expect(placeSubtitle(place({ name: 'Tokyo', label: 'Tokyo, Chiyoda, Japan', kind: 'station' }), 'en')).toBe('Chiyoda, Japan · Station');
    expect(placeSubtitle(place({ name: 'TV Tokyo', label: 'TV Tokyo, Minato, Japan', kind: 'commercial' }), 'en')).toBe('Minato, Japan');
  });

  it('falls back to the country, and to nothing when only the name is known', () => {
    expect(placeSubtitle(place({ name: 'Paris', label: '', countryName: 'France' }), 'en')).toBe('France');
    expect(placeSubtitle(place({ name: 'Somewhere', label: 'Somewhere' }), 'en')).toBe('');
  });
});

describe('placeKey', () => {
  it('tells apart places of one name and treats the same spot as one', () => {
    const tokyo = place({ name: '도쿄', label: '도쿄 · 일본' });
    expect(placeKey(tokyo)).toBe(placeKey({ ...tokyo, label: '도쿄, 일본', lngLat: [139.69001, 35.69001] }));
    expect(placeKey(tokyo)).not.toBe(placeKey({ ...tokyo, lngLat: [55.27, 25.2] }));
  });
});
