import { cutTextToFit } from './push-body.util';

const utf8 = (text: string) => Buffer.byteLength(text, 'utf8');
const graphemes = (text: string) =>
  Array.from(
    new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text),
    (s) => s.segment,
  );

describe('cutTextToFit', () => {
  it('returns the text unchanged when it fits exactly', async () => {
    await expect(cutTextToFit('abcd', 4, utf8)).resolves.toBe('abcd');
  });

  it('keeps the longest head that fits, ending with an ellipsis', async () => {
    await expect(cutTextToFit('abcdefghij', 8, utf8)).resolves.toBe('abcde…');
  });

  it('counts bytes, not characters', async () => {
    const cut = await cutTextToFit('日'.repeat(100), 100, utf8);
    expect(cut).toBe(`${'日'.repeat(32)}…`);
  });

  it.each(['😀', '👨‍👩‍👧‍👦', '🇮🇹', '👍🏽', 'e\u0301'])(
    'never splits %s, at any limit',
    async (emoji) => {
      const text = emoji.repeat(20);
      for (let limit = 3; limit < utf8(text); limit++) {
        const cut = await cutTextToFit(text, limit, utf8);
        expect(utf8(cut as string)).toBeLessThanOrEqual(limit);
        const kept = graphemes((cut as string).slice(0, -1));
        expect(kept.every((g) => g === emoji)).toBe(true);
      }
    },
  );

  it('drops the white space before the ellipsis', async () => {
    await expect(cutTextToFit('hello   world', 11, utf8)).resolves.toBe(
      'hello…',
    );
  });

  it('returns null when not even the ellipsis fits', async () => {
    await expect(cutTextToFit('abcdef', 2, utf8)).resolves.toBeNull();
  });
});
