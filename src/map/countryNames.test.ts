import { describe, expect, it } from 'vitest';
import { CountryNamer } from './countryNames';

describe('CountryNamer', () => {
  const namer = new CountryNamer();

  it('names a country in Korean, English and its own language', () => {
    expect(namer.names('JP', 'Japan')).toEqual({ name: '日本', 'name:ko': '일본', 'name:en': 'Japan' });
    expect(namer.names('DE', 'Germany')).toEqual({ name: 'Deutschland', 'name:ko': '독일', 'name:en': 'Germany' });
  });

  it('spells out countries whose short form is an abbreviation', () => {
    const unitedStates = namer.names('US', 'United States of America');
    expect(unitedStates['name:en']).toBe('United States');
    expect(unitedStates.name).toBe('United States');
    expect(namer.names('GB', 'United Kingdom')['name:en']).toBe('United Kingdom');
  });

  it('prefers the short form where the long one carries a qualifier', () => {
    const hongKong = namer.names('HK', 'Hong Kong');
    expect(hongKong['name:en']).toBe('Hong Kong');
    expect(hongKong['name:ko']).toBe('홍콩');
    expect(hongKong.name).toBe('香港');
  });

  it('uses the fixed names where runtimes disagree', () => {
    const china = namer.names('CN', 'China');
    expect(china['name:ko']).toBe('중국');
    expect(china.name).toBe('中国');
    expect(namer.names('CD', 'Dem. Rep. Congo')['name:en']).toBe('DR Congo');
  });

  it('labels countries in English when their script needs shaping the map cannot do', () => {
    expect(namer.names('IN', 'India').name).toBe('India');
    expect(namer.names('TH', 'Thailand').name).toBe('Thailand');
  });

  it('falls back to the given name for a code without a region name', () => {
    expect(namer.names('QQ', 'Atlantis')).toEqual({ name: 'Atlantis', 'name:ko': 'Atlantis', 'name:en': 'Atlantis' });
  });
});
