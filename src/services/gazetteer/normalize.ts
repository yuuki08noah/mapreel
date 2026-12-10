// Search keys: Hangul broken into keystrokes, Latin folded to plain lowercase letters, everything else dropped.

const HANGUL_SYLLABLE_FIRST = 0xac00;
const HANGUL_SYLLABLE_LAST = 0xd7a3;
const COMPATIBILITY_JAMO_FIRST = 0x3131;
const COMPATIBILITY_JAMO_LAST = 0x3163;
const LAST_COMPATIBILITY_CONSONANT = 0x314e;
const MEDIAL_COUNT = 21;
const FINAL_COUNT = 28;

const INITIALS = [...'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'];
// Compound vowels and finals are spelled as the keys that type them, so "고" is a prefix of "과" and "물ㄱ" of "묽".
const MEDIALS = ['ㅏ', 'ㅐ', 'ㅑ', 'ㅒ', 'ㅓ', 'ㅔ', 'ㅕ', 'ㅖ', 'ㅗ', 'ㅗㅏ', 'ㅗㅐ', 'ㅗㅣ', 'ㅛ', 'ㅜ', 'ㅜㅓ', 'ㅜㅔ', 'ㅜㅣ', 'ㅠ', 'ㅡ', 'ㅡㅣ', 'ㅣ'];
const FINALS = ['', 'ㄱ', 'ㄲ', 'ㄱㅅ', 'ㄴ', 'ㄴㅈ', 'ㄴㅎ', 'ㄷ', 'ㄹ', 'ㄹㄱ', 'ㄹㅁ', 'ㄹㅂ', 'ㄹㅅ', 'ㄹㅌ', 'ㄹㅍ', 'ㄹㅎ', 'ㅁ', 'ㅂ', 'ㅂㅅ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
const COMPOUND_JAMO: Record<string, string> = {
  ㄳ: 'ㄱㅅ', ㄵ: 'ㄴㅈ', ㄶ: 'ㄴㅎ', ㄺ: 'ㄹㄱ', ㄻ: 'ㄹㅁ', ㄼ: 'ㄹㅂ', ㄽ: 'ㄹㅅ', ㄾ: 'ㄹㅌ', ㄿ: 'ㄹㅍ', ㅀ: 'ㄹㅎ', ㅄ: 'ㅂㅅ',
  ㅘ: 'ㅗㅏ', ㅙ: 'ㅗㅐ', ㅚ: 'ㅗㅣ', ㅝ: 'ㅜㅓ', ㅞ: 'ㅜㅔ', ㅟ: 'ㅜㅣ', ㅢ: 'ㅡㅣ',
};
/** Letters that Unicode decomposition leaves untouched. */
const LATIN_SPECIALS: Record<string, string> = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', đ: 'd', ð: 'd', ł: 'l', ı: 'i', þ: 'th', ħ: 'h' };
const COMBINING_MARKS = /[\u0300-\u036f]/g;
/** Conjoining jamo or combining marks: the text may be decomposed (macOS file names, some keyboards). */
const NEEDS_COMPOSITION = /[\u1100-\u11ff\u0300-\u036f]/;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

const foldedCharacters = new Map<string, string>();

function foldCharacter(character: string): string {
  let folded = foldedCharacters.get(character);
  if (folded === undefined) {
    const lower = character.toLowerCase();
    folded = LETTER_OR_DIGIT.test(lower)
      ? [...lower.normalize('NFD').replace(COMBINING_MARKS, '')].map((letter) => LATIN_SPECIALS[letter] ?? letter).join('')
      : '';
    foldedCharacters.set(character, folded);
  }
  return folded;
}

/** The key a name or a query is matched by. Spaces and punctuation vanish, so "sao paulo", "SãoPaulo" and "Sao-Paulo" are one key,
 *  and a syllable still being composed ("도ㅋ") is a prefix of the finished word ("도쿄"). */
export function searchKey(text: string): string {
  const composed = NEEDS_COMPOSITION.test(text) ? text.normalize('NFC') : text;
  let key = '';
  for (let index = 0; index < composed.length; index++) {
    const code = composed.charCodeAt(index);
    if (code >= 0x61 && code <= 0x7a) key += composed[index];
    else if (code >= 0x41 && code <= 0x5a) key += String.fromCharCode(code + 32);
    else if (code >= 0x30 && code <= 0x39) key += composed[index];
    else if (code < 0x80) continue;
    else if (code >= HANGUL_SYLLABLE_FIRST && code <= HANGUL_SYLLABLE_LAST) {
      const offset = code - HANGUL_SYLLABLE_FIRST;
      key += INITIALS[Math.floor(offset / (MEDIAL_COUNT * FINAL_COUNT))] + MEDIALS[Math.floor(offset / FINAL_COUNT) % MEDIAL_COUNT] + FINALS[offset % FINAL_COUNT];
    } else if (code >= COMPATIBILITY_JAMO_FIRST && code <= COMPATIBILITY_JAMO_LAST) key += COMPOUND_JAMO[composed[index]] ?? composed[index];
    else key += foldCharacter(composed[index]);
  }
  return key;
}

/** First consonant of every syllable ("도쿄" → "ㄷㅋ"); '' unless the text is at least two Hangul syllables and nothing else. */
export function initialConsonants(text: string): string {
  let consonants = '';
  let syllables = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code >= HANGUL_SYLLABLE_FIRST && code <= HANGUL_SYLLABLE_LAST) {
      consonants += INITIALS[Math.floor((code - HANGUL_SYLLABLE_FIRST) / (MEDIAL_COUNT * FINAL_COUNT))];
      syllables++;
    } else if (code !== 0x20) return '';
  }
  return syllables >= 2 ? consonants : '';
}

/** True for a search key made of Hangul consonants only: the query is an initial-consonant search ("ㄷㅋ"). */
export function isConsonantKey(key: string): boolean {
  if (key === '') return false;
  for (let index = 0; index < key.length; index++) {
    const code = key.charCodeAt(index);
    if (code < COMPATIBILITY_JAMO_FIRST || code > LAST_COMPATIBILITY_CONSONANT) return false;
  }
  return true;
}
