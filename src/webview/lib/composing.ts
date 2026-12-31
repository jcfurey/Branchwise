/**
 * Whether a key belongs to an input method, which is composing a character or choosing one with
 * it, as with Enter and Escape in its list of candidates. The first key of a composition comes
 * before `isComposing` is set and has only the code 229.
 */
export function composing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}
