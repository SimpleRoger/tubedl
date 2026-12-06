// Single source of truth: tubedl only serves "type beat" videos (e.g. "Drake
// Type Beat", "sad typebeat") — everywhere a video enters the app (search,
// channel feed, download) must check this.
const TYPE_BEAT_RE = /type\s*beat/i;

export function isTypeBeatTitle(title: string | null | undefined): boolean {
  return Boolean(title && TYPE_BEAT_RE.test(title));
}
