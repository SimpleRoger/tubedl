import { useState, useEffect } from "react";
import { useParams, Link } from "wouter";
import { ArrowLeft, Rss, AlertCircle } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { VideoCard } from "../components/video-card";
import { VideoSkeleton } from "../components/video-skeleton";
import { DownloadModal } from "../components/download-modal";
import { Header } from "../components/header";
import { customFetch, useSavedVideos } from "@workspace/api-client-react";
import type { Video } from "@workspace/api-client-react";

interface ChannelInfo {
  id: string;
  name: string;
  thumbnailUrl: string | null;
}

export default function Channel() {
  const { channelId } = useParams<{ channelId: string }>();
  const [channel, setChannel] = useState<ChannelInfo | null>(null);
  const [videos, setVideos] = useState<Video[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedVideo, setSelectedVideo] = useState<Video | null>(null);

  const { savedIds, toggleSave } = useSavedVideos();

  useEffect(() => {
    if (!channelId) return;
    setIsLoading(true);
    setError(null);
    setChannel(null);
    setVideos([]);
    customFetch<{ channel: ChannelInfo; videos: Video[] }>(
      `/api/channel-videos?channelId=${encodeURIComponent(channelId)}`,
    )
      .then((data) => {
        setChannel(data.channel);
        setVideos(data.videos);
      })
      .catch((err: any) => setError(err.message ?? "Couldn't load this channel"))
      .finally(() => setIsLoading(false));
  }, [channelId]);

  return (
    <div className="min-h-screen bg-background flex flex-col font-sans">
      <Header />

      <main className="flex-1 max-w-[1400px] w-full mx-auto px-4 sm:px-6 py-8">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-sm text-text-muted hover:text-text-main transition-colors mb-6"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </Link>

        {/* Channel header */}
        {channel && (
          <div className="flex items-center gap-4 mb-8">
            {channel.thumbnailUrl ? (
              <img
                src={channel.thumbnailUrl}
                alt={channel.name}
                className="w-16 h-16 rounded-full object-cover bg-surface-hover shadow-md border border-border"
              />
            ) : (
              <div className="w-16 h-16 rounded-full bg-surface-hover flex items-center justify-center text-xl font-bold text-text-muted border border-border">
                {channel.name.charAt(0).toUpperCase()}
              </div>
            )}
            <div>
              <h1 className="text-2xl font-display font-bold text-text-main">{channel.name}</h1>
              <p className="text-text-muted text-sm">
                {videos.length} type beat{videos.length === 1 ? "" : "s"}
              </p>
            </div>
          </div>
        )}

        {isLoading && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {Array.from({ length: 8 }).map((_, i) => <VideoSkeleton key={i} />)}
          </div>
        )}

        {error && !isLoading && (
          <div className="flex items-center gap-3 p-4 rounded-xl bg-red-500/10 border border-red-500/20 mb-6">
            <AlertCircle className="w-5 h-5 text-red-400 shrink-0" />
            <p className="text-sm text-red-400">{error}</p>
          </div>
        )}

        {!isLoading && !error && videos.length === 0 && (
          <div className="flex flex-col items-center justify-center py-24 text-center">
            <Rss className="w-10 h-10 text-border-hover mb-4" />
            <p className="text-lg font-semibold text-text-main mb-2">No type beats found</p>
            <p className="text-text-muted text-sm">This channel hasn't posted any videos with "type beat" in the title.</p>
          </div>
        )}

        {!isLoading && videos.length > 0 && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.3 }}
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4"
          >
            {videos.map((video, i) => (
              <motion.div
                key={video.videoId}
                initial={{ opacity: 0, y: 16 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.3, delay: Math.min(i * 0.04, 0.5) }}
              >
                <VideoCard
                  video={video}
                  onClick={setSelectedVideo}
                  isSaved={savedIds.has(video.videoId)}
                  onToggleSave={toggleSave}
                />
              </motion.div>
            ))}
          </motion.div>
        )}
      </main>

      <AnimatePresence>
        {selectedVideo && (
          <DownloadModal
            key={selectedVideo.videoId}
            video={selectedVideo}
            onClose={() => setSelectedVideo(null)}
            isSaved={savedIds.has(selectedVideo.videoId)}
            onToggleSave={toggleSave}
            onSelectVideo={setSelectedVideo}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
