// In-app webviews (a link tapped inside KakaoTalk, Instagram, ...) keep their own storage, and many drop it when the
// view is closed. Films made there are at risk, so the app says so and offers the way out to a real browser.

export type InAppName = 'kakaotalk' | 'instagram' | 'facebook' | 'line' | 'naver' | 'daum' | 'everytime' | 'webview';

export interface InAppBrowser {
  app: InAppName;
  platform: 'android' | 'ios' | 'other';
}

const APP_MARKERS: [app: InAppName, marker: RegExp][] = [
  ['kakaotalk', /KAKAOTALK/i],
  ['instagram', /\bInstagram\b/i],
  ['facebook', /\bFB(?:AN|AV|_IAB)\//],
  ['line', /\bLine\/\d/i],
  ['naver', /NAVER\(inapp/i],
  ['daum', /DaumApps/i],
  ['everytime', /everytimeApp/i],
  // Other apps that open links in their own view, and the plain Android WebView marker.
  ['webview', /KAKAOSTORY|\bBAND\/|\bTwitter|TikTok|musical_ly|BytedanceWebview|Snapchat|; wv\)/i],
];

/** `standalone`: the page runs as an installed home-screen app, which on iOS also lacks the Safari token but keeps its storage. */
export function detectInAppBrowser(userAgent: string, standalone = false): InAppBrowser | null {
  const platform = /Android/i.test(userAgent) ? 'android' : /iPhone|iPad|iPod/.test(userAgent) ? 'ios' : 'other';
  for (const [app, marker] of APP_MARKERS) if (marker.test(userAgent)) return { app, platform };
  // Every real iOS browser carries "Safari/"; a bare WKWebView inside some app does not.
  if (platform === 'ios' && !standalone && /AppleWebKit/.test(userAgent) && !/Safari\//.test(userAgent)) return { app: 'webview', platform };
  return null;
}

/** A URL that makes the host app hand `url` to a real browser, or null where there is no such way (iOS apps other
 *  than KakaoTalk): the link then has to be copied and pasted into Safari by hand. */
export function externalBrowserHref(browser: InAppBrowser, url: string): string | null {
  if (browser.app === 'kakaotalk') return `kakaotalk://web/openExternal?url=${encodeURIComponent(url)}`;
  if (browser.platform !== 'android') return null;
  const { protocol, host, pathname, search, hash } = new URL(url);
  // Android reads everything before the last "#Intent;" as the address, so the page's own fragment survives.
  return `intent://${host}${pathname}${search}${hash}#Intent;scheme=${protocol.slice(0, -1)};package=com.android.chrome;end`;
}
