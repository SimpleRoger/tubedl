// Tiny shared store so only one VideoCard across the whole app plays its
// inline preview at a time, without threading state through every page.
type Listener = () => void;

let currentId: string | null = null;
const listeners = new Set<Listener>();

export function getPlayingVideoId(): string | null {
  return currentId;
}

export function setPlayingVideoId(id: string | null): void {
  currentId = id;
  listeners.forEach((l) => l());
}

export function subscribePlayingVideo(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
