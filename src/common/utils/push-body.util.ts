const ELLIPSIS = '…';

/**
 * The longest head of `text` that fits, cut between whole characters (grapheme
 * clusters, so an emoji is never split) and ending with "…". `sizeOf` measures
 * the whole payload built around a candidate, in bytes, because escaping and
 * encryption change its weight. Returns `text` itself when it already fits, and
 * null when not even the ellipsis does.
 */
export async function cutTextToFit(
  text: string,
  maxBytes: number,
  sizeOf: (candidate: string) => number | Promise<number>,
): Promise<string | null> {
  if ((await sizeOf(text)) <= maxBytes) {
    return text;
  }

  // Each UTF-16 unit costs at least one byte: nothing past maxBytes can fit.
  const boundaries = Array.from(
    new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(
      text.slice(0, maxBytes),
    ),
    (segment) => segment.index,
  );
  const cutAt = (index: number) =>
    text.slice(0, boundaries[index]).trimEnd() + ELLIPSIS;

  let best: string | null = null;
  let low = 0;
  let high = boundaries.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate = cutAt(middle);
    if ((await sizeOf(candidate)) <= maxBytes) {
      best = candidate;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return best;
}
