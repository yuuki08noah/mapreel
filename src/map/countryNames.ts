/** A country's label in each language the map can show; keys match the OpenMapTiles name properties. */
export interface CountryNames {
  /** As written in the country's own main language, or English where the map cannot draw that script. */
  name: string;
  'name:ko': string;
  'name:en': string;
}

/** Names where browsers disagree (Safari says 중국 본토 / 中国大陆) or CLDR's form reads oddly on a map. */
const NAME_OVERRIDES: Record<string, Record<string, string>> = {
  ko: { CN: '중국', CD: '콩고민주공화국', CG: '콩고' },
  en: { CD: 'DR Congo', CG: 'Congo' },
  zh: { CN: '中国' },
};

/**
 * Scripts the map draws correctly glyph by glyph. Scripts that need shaping beyond that (Devanagari, Thai, Khmer,
 * ...) would come out garbled, so those countries are labelled in English.
 */
const DRAWABLE_SCRIPTS: Record<string, true> = { Latn: true, Cyrl: true, Grek: true, Armn: true, Geor: true, Arab: true, Hebr: true, Kore: true, Hans: true, Hant: true, Jpan: true };

const BARE_ABBREVIATION = /^[A-Z]{2,3}$/;

/** Looks up region names per locale, reusing each locale's formatters across countries. */
export class CountryNamer {
  private readonly formatters = new Map<string, readonly Intl.DisplayNames[]>();
  private readonly supported = typeof Intl.DisplayNames === 'function';

  /** `fallback` is used for a language this runtime has no name in. */
  names(alpha2: string, fallback: string): CountryNames {
    const english = this.nameIn('en', alpha2) ?? fallback;
    return {
      name: this.localName(alpha2) ?? english,
      'name:ko': this.nameIn('ko', alpha2) ?? fallback,
      'name:en': english,
    };
  }

  /** The name in `locale` (an Intl locale such as `intlLocale()`); undefined when this runtime has none.
   *  CLDR's short form wins where it is shorter (홍콩 over 홍콩(중국 특별행정구)), unless it is a bare abbreviation (US, UK). */
  nameIn(locale: string, alpha2: string): string | undefined {
    const language = locale.split('-')[0];
    const override = NAME_OVERRIDES[language]?.[alpha2];
    if (override) return override;
    if (!this.supported) return undefined;
    let formatters = this.formatters.get(locale);
    if (!formatters) {
      try {
        formatters = [new Intl.DisplayNames(locale, { type: 'region' }), new Intl.DisplayNames(locale, { type: 'region', style: 'short' })];
      } catch {
        formatters = [];
      }
      this.formatters.set(locale, formatters);
    }
    let best: string | undefined;
    for (const formatter of formatters) {
      try {
        const name = formatter.of(alpha2);
        if (!name || name === alpha2 || BARE_ABBREVIATION.test(name)) continue;
        if (best === undefined || name.length < best.length) best = name;
      } catch {
        // Unknown region code for this runtime's locale data: the caller falls back.
      }
    }
    return best;
  }

  private localName(alpha2: string): string | undefined {
    if (!this.supported || typeof Intl.Locale !== 'function') return undefined;
    try {
      const { language, script } = new Intl.Locale(`und-${alpha2}`).maximize();
      if (!script || !DRAWABLE_SCRIPTS[script]) return undefined;
      return this.nameIn(`${language}-${script}`, alpha2);
    } catch {
      return undefined;
    }
  }
}
