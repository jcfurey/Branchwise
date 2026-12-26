/**
 * What VS Code opens in a preview of its own rather than as text, by the end of the file name.
 * Previews read files, so they cannot show a `branchwise:` document, which has only a text.
 */
const PREVIEWS = {
  image: /\.(?:avif|bmp|gif|ico|jpe|jpe?g|png|svg|webp)$/i,
  video: /\.(?:mp4|webm)$/i,
  audio: /\.(?:mp3|og[ag]|wav)$/i,
  pdf: /\.pdf$/i
} as const;

export type PreviewKind = keyof typeof PREVIEWS;

/** The kind of preview VS Code opens the file `path` in, or null when it opens it as text. */
export function previewKind(path: string): PreviewKind | null {
  const kinds = Object.keys(PREVIEWS) as PreviewKind[];
  return kinds.find((kind) => PREVIEWS[kind].test(path)) ?? null;
}
