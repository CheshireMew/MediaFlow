const UN_SPACED_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f]/u;
const CLOSING_PUNCTUATION = /^[,.;:!?，。；：！？、)\]}）】》」』]/u;
const OPENING_PUNCTUATION = /[([{（【《「『]$/u;

/** Preserve existing whitespace; supply the word boundary missing between cues. */
export function mergeSubtitleTexts(texts: string[]): string {
  const parts: string[] = [];
  let last = '';
  for (const text of texts) {
    if (!text) continue;
    const first = text.match(/^./su)?.[0] ?? '';
    const needsSpace = Boolean(last) && !/\s/u.test(last) && !/\s/u.test(first)
      && !UN_SPACED_SCRIPT.test(last) && !UN_SPACED_SCRIPT.test(first)
      && !CLOSING_PUNCTUATION.test(first) && !OPENING_PUNCTUATION.test(last);
    if (needsSpace) parts.push(' ');
    parts.push(text);
    last = text.slice(-2).match(/.$/su)?.[0] ?? '';
  }
  return parts.join('');
}
