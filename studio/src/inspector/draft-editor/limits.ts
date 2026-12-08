/** Draft body limit (STORAGE_LIMITS body, K1): longer input is refused by the editor and by insertions. */
export const DRAFT_MAX_LENGTH = 100000;
/** Status band 40px + 34px breathing room: the typing line never sits on the band (§6.18.4). */
export const DRAFT_SCROLL_PADDING_BOTTOM = 74;

/** Smallest single change that turns `before` into `after` (keeps caret and undo history meaningful). */
export function minimalChange(before: string, after: string): { from: number; to: number; insert: string } {
  let start = 0;
  const limit = Math.min(before.length, after.length);
  while (start < limit && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  let endBefore = before.length, endAfter = after.length;
  while (endBefore > start && endAfter > start && before.charCodeAt(endBefore - 1) === after.charCodeAt(endAfter - 1)) { endBefore--; endAfter--; }
  return { from: start, to: endBefore, insert: after.slice(start, endAfter) };
}
