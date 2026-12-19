import { useSyncExternalStore } from "react";
import { formatDistanceToNow } from "date-fns";
import { Link } from "wouter";
import { Play, Bookmark, Music2, Loader2, AlertCircle, X } from "lucide-react";
import type { Video, Mp3ExtractionState } from "@workspace/api-client-react";
import { formatViews, formatDuration } from "../lib/utils";
import { getPlayingVideoId, setPlayingVideoId, subscribePlayingVideo } from "../lib/playing-video-store";

interface VideoCardProps {
  video: Video;
  onClick: (video: Video) => void;
  isSaved?: boolean;
  onToggleSave?: (video: Video) => void;
  mp3Ready?: boolean;
  mp3Extraction?: Mp3ExtractionState;
  onExtractMp3?: (video: Video) => void;
}

export function VideoCard({
  video, onClick, isSaved, onToggleSave, mp3Ready, mp3Extraction, onExtractMp3,
}: VideoCardProps) {
  const playingId = useSyncExternalStore(subscribePlayingVideo, getPlayingVideoId);
  const isPlaying = playingId === video.videoId;

  const publishedDate = new Date(video.publishedAt);
  const relativeDate = isNaN(publishedDate.getTime())
    ? video.publishedAt
    : formatDistanceToNow(publishedDate, { addSuffix: true });

  const durationFormatted = formatDuration(video.duration);

  return (
    <div className="group flex flex-col gap-3 w-full">
      {/* Thumbnail — click plays the beat inline, right here in the grid */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => setPlayingVideoId(isPlaying ? null : video.videoId)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") setPlayingVideoId(isPlaying ? null : video.videoId);
        }}
        className="relative aspect-video rounded-xl overflow-hidden bg-surface shadow-lg border border-border group-hover:border-border-hover transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        {isPlaying ? (
          <>
            <iframe
              src={`https://www.youtube.com/embed/${video.videoId}?autoplay=1&rel=0`}
              title={video.title}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              allowFullScreen
              className="absolute inset-0 w-full h-full"
            />
            <button
              onClick={(e) => { e.stopPropagation(); setPlayingVideoId(null); }}
              title="Stop"
              className="absolute top-2 right-2 z-10 p-1.5 rounded-full bg-black/70 text-white/80 hover:text-white hover:bg-black/90 transition-colors backdrop-blur-sm"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </>
        ) : (
          <>
            <img
              src={video.thumbnailUrl}
              alt={video.title}
              className="object-cover w-full h-full transition-transform duration-500 ease-out group-hover:scale-105"
              loading="lazy"
            />

            {/* Duration Pill */}
            {durationFormatted && (
              <div className="absolute bottom-2 right-2 bg-black/80 px-1.5 py-0.5 rounded text-xs font-medium text-white backdrop-blur-sm">
                {durationFormatted}
              </div>
            )}

            {/* MP3 status pill */}
            {mp3Ready !== undefined && (
              mp3Ready ? (
                <div className="absolute bottom-2 left-2 flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium backdrop-blur-sm bg-primary/90 text-white">
                  <Music2 className="w-3 h-3" />
                  MP3 ready
                </div>
              ) : mp3Extraction?.status === "running" ? (
                <div className="absolute bottom-2 left-2 flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium backdrop-blur-sm bg-black/70 text-white/90">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  {mp3Extraction.pct}%
                </div>
              ) : (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onExtractMp3?.(video);
                  }}
                  title={mp3Extraction?.status === "error" ? mp3Extraction.error : "Extract mp3"}
                  className={`absolute bottom-2 left-2 flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium backdrop-blur-sm transition-colors ${
                    mp3Extraction?.status === "error"
                      ? "bg-red-500/80 text-white hover:bg-red-500"
                      : "bg-black/70 text-white/70 hover:text-white hover:bg-black/85"
                  }`}
                >
                  {mp3Extraction?.status === "error" ? (
                    <AlertCircle className="w-3 h-3" />
                  ) : (
                    <Music2 className="w-3 h-3" />
                  )}
                  {mp3Extraction?.status === "error" ? "Retry" : "Not extracted"}
                </button>
              )
            )}

            {/* Save button */}
            {onToggleSave && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleSave(video);
                }}
                title={isSaved ? "Remove from saved" : "Save video"}
                className={`absolute top-2 left-2 p-1.5 rounded-full backdrop-blur-sm transition-colors ${
                  isSaved
                    ? "bg-primary text-white"
                    : "bg-black/60 text-white/80 hover:text-white hover:bg-black/80"
                }`}
              >
                <Bookmark className="w-4 h-4" fill={isSaved ? "currentColor" : "none"} />
              </button>
            )}

            {/* Play Overlay */}
            <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity duration-300 flex items-center justify-center pointer-events-none">
              <div className="w-14 h-14 bg-primary/90 text-white rounded-full flex items-center justify-center shadow-[0_0_20px_rgba(255,0,0,0.4)] backdrop-blur-sm transform scale-90 group-hover:scale-100 transition-transform duration-300">
                <Play className="w-6 h-6 ml-1" fill="currentColor" />
              </div>
            </div>
          </>
        )}
      </div>

      {/* Metadata — click the title to open the download panel */}
      <div className="flex gap-3 items-start pr-2">
        <Link
          href={`/channel/${video.channelId}`}
          onClick={(e) => e.stopPropagation()}
          className="shrink-0"
          title={`See all of ${video.channelName}'s type beats`}
        >
          {video.channelThumbnailUrl ? (
            <img
              src={video.channelThumbnailUrl}
              alt={video.channelName}
              className="w-9 h-9 rounded-full object-cover bg-surface-hover shadow-md border border-border hover:border-primary/60 transition-colors pt-0.5"
            />
          ) : (
            <div className="w-9 h-9 rounded-full bg-surface-hover flex items-center justify-center text-xs font-bold text-text-muted border border-border hover:border-primary/60 transition-colors mt-0.5">
              {video.channelName.charAt(0).toUpperCase()}
            </div>
          )}
        </Link>

        <div
          role="button"
          tabIndex={0}
          onClick={() => onClick(video)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") onClick(video);
          }}
          className="flex flex-col min-w-0 cursor-pointer focus:outline-none"
        >
          <h3
            className="text-text-main font-semibold text-sm sm:text-base line-clamp-2 leading-snug hover:text-primary transition-colors duration-200"
            title={video.title}
          >
            {video.title}
          </h3>
          <div className="text-text-muted text-xs sm:text-sm mt-1.5 flex flex-col gap-0.5">
            <Link
              href={`/channel/${video.channelId}`}
              onClick={(e) => e.stopPropagation()}
              className="font-medium line-clamp-1 hover:text-primary transition-colors w-fit"
            >
              {video.channelName}
            </Link>
            <div className="flex items-center gap-1.5 whitespace-nowrap text-[13px]">
              {video.viewCount && <span>{formatViews(video.viewCount)} views</span>}
              {video.viewCount && <span className="w-1 h-1 rounded-full bg-text-muted/40 shrink-0" />}
              <span>{relativeDate}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
