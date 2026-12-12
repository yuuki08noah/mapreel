import { describe, expect, it } from 'vitest';
import { parseGoogleMapsUrl } from './importers';

describe('parseGoogleMapsUrl', () => {
  it('reads directions with the coordinates Google resolved for each waypoint', async () => {
    const places = await parseGoogleMapsUrl(
      'https://www.google.com/maps/dir/Seoul+Station,+405+Hangang-daero,+Jung+District,+Seoul/Busan+Station,+206+Jungang-daero,+Dong-gu,+Busan/@36.3393741,126.8296143,8z/data=!3m1!4b1!4m14!4m13!1m5!1m1!1s0x357ca2606f4e3c3b:0xd09a5a8e0aa32f8b!2m2!1d126.9706519!2d37.5550399!1m5!1m1!1s0x3568e9a0c53cd5b9:0x4d35d8f8d1bf0d0f!2m2!1d129.0415231!2d35.1151602!3e3?entry=ttu',
    );
    expect(places).toEqual([
      { name: 'Seoul Station', lngLat: [126.9706519, 37.5550399] },
      { name: 'Busan Station', lngLat: [129.0415231, 35.1151602] },
    ]);
  });

  it('keeps percent-encoded Korean waypoint names for geocoding when the link has no coordinates', async () => {
    const places = await parseGoogleMapsUrl(
      'https://www.google.co.kr/maps/dir/%EC%84%9C%EC%9A%B8%EC%97%AD/%EB%8C%80%EC%A0%84%EC%97%AD/%EB%B6%80%EC%82%B0%EC%97%AD/@36.3,127.4,8z',
    );
    expect(places).toEqual([
      { name: '서울역', lngLat: null },
      { name: '대전역', lngLat: null },
      { name: '부산역', lngLat: null },
    ]);
  });

  it('does not treat the viewport of a directions link as a stop', async () => {
    const places = await parseGoogleMapsUrl('https://www.google.com/maps/dir/Paris,+France/Lyon,+France/@47.3,3.1,7z');
    expect(places).toEqual([
      { name: 'Paris, France', lngLat: null },
      { name: 'Lyon, France', lngLat: null },
    ]);
  });

  it('reads waypoints typed as coordinates, latitude first', async () => {
    const places = await parseGoogleMapsUrl('https://www.google.com/maps/dir/37.5665,126.9780/35.1796,+129.0756/');
    expect(places.map((place) => place.lngLat)).toEqual([
      [126.978, 37.5665],
      [129.0756, 35.1796],
    ]);
    expect(places[0].name).toBe('37.5665, 126.9780');
  });

  it('leaves every waypoint to the geocoder when Google resolved only some of them', async () => {
    const places = await parseGoogleMapsUrl(
      'https://www.google.com/maps/dir/Seoul+Station/some+unknown+text/@36.3,126.8,8z/data=!4m9!4m8!1m5!1m1!1s0x357ca2606f4e3c3b:0xd09a5a8e0aa32f8b!2m2!1d126.9706519!2d37.5550399!1m0!3e0',
    );
    expect(places).toEqual([
      { name: 'Seoul Station', lngLat: null },
      { name: 'some unknown text', lngLat: null },
    ]);
  });

  it('prefers the pin of a place page over the viewport centre', async () => {
    const places = await parseGoogleMapsUrl(
      'https://www.google.com/maps/place/Gyeongbokgung+Palace/@37.579617,126.974847,17z/data=!3m1!4b1!4m6!3m5!1s0x357ca2c74aeddea1:0x8b3046532cc715f6!8m2!3d37.579617!4d126.977041!16zL20vMDJ2NnNw?entry=ttu',
    );
    expect(places).toEqual([{ name: 'Gyeongbokgung Palace', lngLat: [126.977041, 37.579617] }]);
  });

  it('falls back to the viewport centre for a place page without a pin', async () => {
    const places = await parseGoogleMapsUrl('https://www.google.com/maps/place/Eiffel+Tower/@48.8583701,2.2944813,17z');
    expect(places).toEqual([{ name: 'Eiffel Tower', lngLat: [2.2944813, 48.8583701] }]);
  });

  it('reads a dropped pin whose name is written in degrees, minutes and seconds', async () => {
    const places = await parseGoogleMapsUrl(
      "https://www.google.com/maps/place/37%C2%B033'21.2%22N+126%C2%B058'14.2%22E/@37.5559,126.9681,17z/data=!3m1!4b1!4m4!3m3!8m2!3d37.5559!4d126.9706",
    );
    expect(places).toEqual([{ name: '37°33\'21.2"N 126°58\'14.2"E', lngLat: [126.9706, 37.5559] }]);
  });

  it('reads ?q= as a name, decoding + as a space, or as coordinates', async () => {
    expect(await parseGoogleMapsUrl('https://www.google.com/maps?q=Eiffel+Tower,+Paris')).toEqual([
      { name: 'Eiffel Tower, Paris', lngLat: null },
    ]);
    expect(await parseGoogleMapsUrl('https://maps.google.com/?q=48.8584,2.2945')).toEqual([
      { name: '48.8584, 2.2945', lngLat: [2.2945, 48.8584] },
    ]);
    expect(await parseGoogleMapsUrl('maps.google.com/?q=loc:-33.8568,151.2153+(Opera+House)')).toEqual([
      { name: 'Opera House', lngLat: [151.2153, -33.8568] },
    ]);
  });

  it('reads legacy saddr/daddr directions including "to:" stopovers', async () => {
    const places = await parseGoogleMapsUrl('https://maps.google.com/maps?saddr=Seoul+Station&daddr=Daejeon+Station+to:Busan+Station');
    expect(places.map((place) => place.name)).toEqual(['Seoul Station', 'Daejeon Station', 'Busan Station']);
  });

  it('reads Maps URLs API directions (origin, waypoints, destination)', async () => {
    const places = await parseGoogleMapsUrl('https://www.google.com/maps/dir/?api=1&origin=Paris&destination=Lyon&waypoints=Dijon%7C47.0260,4.8400');
    expect(places).toEqual([
      { name: 'Paris', lngLat: null },
      { name: 'Dijon', lngLat: null },
      { name: '47.0260, 4.8400', lngLat: [4.84, 47.026] },
      { name: 'Lyon', lngLat: null },
    ]);
  });

  it('reads a bare map position', async () => {
    const places = await parseGoogleMapsUrl('https://www.google.com/maps/@37.5665,126.978,12z');
    expect(places).toEqual([{ name: '37.5665, 126.9780', lngLat: [126.978, 37.5665] }]);
  });

  it('asks for the full address when given a short link', async () => {
    await expect(parseGoogleMapsUrl('https://maps.app.goo.gl/AbCdEf123456')).rejects.toThrow(/address bar/);
    await expect(parseGoogleMapsUrl('https://goo.gl/maps/xyz')).rejects.toMatchObject({ messages: { ko: expect.stringMatching(/주소창/) } });
  });

  it('rejects links that are not Google Maps or carry no place', async () => {
    await expect(parseGoogleMapsUrl('https://map.naver.com/p/search/%EC%84%9C%EC%9A%B8%EC%97%AD')).rejects.toThrow(/Google Maps link/);
    await expect(parseGoogleMapsUrl('https://www.google.com/maps')).rejects.toThrow(/find a place/);
  });
});
