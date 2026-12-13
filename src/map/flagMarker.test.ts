import { expect, it } from 'vitest';
import { flagImageId } from './flagMarker';

it('resolves local flag artwork for destination codes regardless of case', () => {
  expect(flagImageId('kr')).toBe('flag:KR');
  expect(flagImageId('JP')).toBe('flag:JP');
  expect(flagImageId('FR')).toBe('flag:FR');
});

it('leaves unknown countries unmarked instead of requesting a broken flag', () => {
  for (const code of [undefined, '', 'ZZ', 'USA', '??']) expect(flagImageId(code)).toBeUndefined();
});
