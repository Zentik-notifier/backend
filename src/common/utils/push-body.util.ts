import { maxLength } from 'class-validator';

const ELLIPSIS = '…';
/**
 * The body limit before it was raised. A body within it is never cut: when its
 * payload is too big, the push service refuses it and the fallbacks take over.
 */
const NEVER_CUT_BODY_LENGTH = 500;

/** Whether a push may carry this body cut. Counts as @MaxLength does. */
export function mayCutBody(body: string | null | undefined): body is string {
  return !!body && !maxLength(body, NEVER_CUT_BODY_LENGTH);
}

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
