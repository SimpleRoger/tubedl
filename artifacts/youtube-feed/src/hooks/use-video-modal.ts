import { useState } from "react";
import type { Video } from "@workspace/api-client-react";
import { setPlayingVideoId } from "../lib/playing-video-store";

/** Drives the download modal + its back-navigation history across a page. */
export function useVideoModal() {
  const [selectedVideo, setSelectedVideo] = useState<Video | null>(null);
  const [history, setHistory] = useState<Video[]>([]);

  function open(video: Video) {
    setPlayingVideoId(null);
    setHistory([]);
    setSelectedVideo(video);
  }

  function selectRelated(video: Video) {
    setHistory((h) => (selectedVideo ? [...h, selectedVideo] : h));
    setSelectedVideo(video);
  }

  function goBack() {
    setHistory((h) => {
      if (h.length === 0) return h;
      setSelectedVideo(h[h.length - 1]);
      return h.slice(0, -1);
    });
  }

  function close() {
    setSelectedVideo(null);
    setHistory([]);
  }

  return { selectedVideo, open, selectRelated, goBack, close, canGoBack: history.length > 0 };
}
