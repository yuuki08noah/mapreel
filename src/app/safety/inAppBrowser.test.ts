import { describe, expect, it } from 'vitest';
import { detectInAppBrowser, externalBrowserHref } from './inAppBrowser';

const IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; SM-S921N) AppleWebKit/537.36 (KHTML, like Gecko)';

describe('in-app browser detection', () => {
  it('recognises the apps links are usually opened in, on both platforms', () => {
    expect(detectInAppBrowser(`${ANDROID} Version/4.0 Chrome/126.0.6478.71 Mobile Safari/537.36;KAKAOTALK 2410870`)).toEqual({ app: 'kakaotalk', platform: 'android' });
    expect(detectInAppBrowser(`${IOS} Mobile/15E148 KAKAOTALK 10.8.5`)).toEqual({ app: 'kakaotalk', platform: 'ios' });
    expect(detectInAppBrowser('KAKAOTALK 10.0')).toEqual({ app: 'kakaotalk', platform: 'other' });
    expect(detectInAppBrowser(`${IOS} Mobile/15E148 Instagram 336.0.0.21.90 (iPhone15,2; iOS 17_5; ko_KR)`)).toEqual({ app: 'instagram', platform: 'ios' });
    expect(detectInAppBrowser(`${ANDROID} Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/470.0.0.31.105;]`)).toEqual({ app: 'facebook', platform: 'android' });
    expect(detectInAppBrowser(`${IOS} Mobile/15E148 Safari Line/14.9.0`)).toEqual({ app: 'line', platform: 'ios' });
    expect(detectInAppBrowser(`${ANDROID} Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36 NAVER(inapp; search; 2000; 12.8.2)`)).toEqual({ app: 'naver', platform: 'android' });
    expect(detectInAppBrowser(`${ANDROID} Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36 DaumApps/7.5.1`)).toEqual({ app: 'daum', platform: 'android' });
    expect(detectInAppBrowser(`${IOS} Mobile/15E148 everytimeApp`)).toEqual({ app: 'everytime', platform: 'ios' });
    expect(detectInAppBrowser(`${IOS} Mobile/15E148`)).toEqual({ app: 'webview', platform: 'ios' });
    expect(detectInAppBrowser('Mozilla/5.0 (Linux; Android 14; SM-S921N; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36')).toEqual({ app: 'webview', platform: 'android' });
  });

  it('leaves real browsers and the installed app alone', () => {
    expect(detectInAppBrowser(`${IOS} Version/17.5 Mobile/15E148 Safari/604.1`)).toBeNull();
    expect(detectInAppBrowser(`${IOS} CriOS/126.0.6478.54 Mobile/15E148 Safari/604.1`)).toBeNull();
    expect(detectInAppBrowser(`${ANDROID} Chrome/126.0.0.0 Mobile Safari/537.36`)).toBeNull();
    expect(detectInAppBrowser(`${ANDROID} SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36`)).toBeNull();
    expect(detectInAppBrowser(`${ANDROID} Chrome/124.0.0.0 Whale/1.0.0.0 Crosswalk/28.124.0.11 Mobile Safari/537.36`)).toBeNull();
    expect(detectInAppBrowser(`${IOS} Mobile/15E148`, true)).toBeNull();
    expect(detectInAppBrowser('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15')).toBeNull();
  });
});

describe('way out to a real browser', () => {
  const url = 'https://yuuki08noah.github.io/mapreel/app/#/import/1abc-_';

  it('asks KakaoTalk to open the address outside, on either platform', () => {
    expect(externalBrowserHref({ app: 'kakaotalk', platform: 'ios' }, url)).toBe(`kakaotalk://web/openExternal?url=${encodeURIComponent(url)}`);
  });

  it('hands the address, fragment included, to Chrome from other Android apps', () => {
    expect(externalBrowserHref({ app: 'instagram', platform: 'android' }, url)).toBe(
      'intent://yuuki08noah.github.io/mapreel/app/#/import/1abc-_#Intent;scheme=https;package=com.android.chrome;end',
    );
  });

  it('has no way out of other iOS apps but copying the link', () => {
    expect(externalBrowserHref({ app: 'instagram', platform: 'ios' }, url)).toBeNull();
  });
});
