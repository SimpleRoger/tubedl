import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, channelsTable } from "@workspace/db";
import { ListVideosQueryParams, ListVideosResponse } from "@workspace/api-zod";
import { fetchRecentVideos, fetchPopularVideos, resolveChannelInfo, getApiKey, decodeHtml } from "../lib/youtube";
import { isTypeBeatTitle } from "../lib/type-beat";

const YOUTUBE_API_BASE = "https://www.googleapis.com/youtube/v3";

const router: IRouter = Router();

router.get("/videos", async (req, res): Promise<void> => {
  const queryParsed = ListVideosQueryParams.safeParse(req.query);
  if (!queryParsed.success) {
    res.status(400).json({ error: queryParsed.error.message });
    return;
  }

  const { channelId: filterChannelId, order } = queryParsed.data;

  let channels;
  if (filterChannelId != null) {
    channels = await db
      .select()
      .from(channelsTable)
      .where(eq(channelsTable.id, filterChannelId));
  } else {
    channels = await db.select().from(channelsTable);
  }

  if (channels.length === 0) {
    res.json([]);
    return;
  }

  const fetchFn = order === "popular" ? fetchPopularVideos : fetchRecentVideos;

  const videoArrays = await Promise.all(
    channels.map((ch) =>
      fetchFn(ch.youtubeChannelId, ch.name, ch.thumbnailUrl ?? null)
    )
  );

  const allVideos = videoArrays.flat();
  if (order === "popular") {
    allVideos.sort(
      (a, b) => Number(b.viewCount ?? 0) - Number(a.viewCount ?? 0)
    );
  } else {
    allVideos.sort(
      (a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime()
    );
  }

  res.json(ListVideosResponse.parse(allVideos));
});

// ── General video search ──────────────────────────────────────────────────────
// Returns results shaped like Video[] so the frontend can reuse VideoCard / VideoPlayerModal
router.get("/videos/search", async (req, res): Promise<void> => {
  if (process.env.YOUTUBE_SEARCH_DISABLED === "true") {
    res.status(503).json({ error: "Search is temporarily disabled", disabled: true });
    return;
  }

  const q = String(req.query.q ?? "").trim();
  if (!q) { res.status(400).json({ error: "q is required" }); return; }

  const maxResults = Math.min(Number(req.query.maxResults ?? 20), 50);
  const apiKey = getApiKey();

  // tubedl only serves type beats — bias the query so YouTube's own ranking
  // does the heavy lifting, then hard-filter the titles below as a guarantee.
  const effectiveQuery = isTypeBeatTitle(q) ? q : `${q} type beat`;

  // Search — request extra results because we'll filter out Shorts (<= 60s)
  // and anything that isn't actually a type beat.
  const fetchCount = Math.min(maxResults * 3, 50);
  const searchUrl =
    `${YOUTUBE_API_BASE}/search?part=snippet&type=video&q=${encodeURIComponent(effectiveQuery)}` +
    `&maxResults=${fetchCount}&key=${apiKey}`;
  const searchResp = await fetch(searchUrl);
  if (!searchResp.ok) {
    res.status(502).json({ error: `YouTube API error: ${searchResp.status}` });
    return;
  }
  const searchData = (await searchResp.json()) as {
    items?: Array<{
      id: { videoId: string };
      snippet: {
        title: string;
        channelId: string;
        channelTitle: string;
        description: string;
        publishedAt: string;
        thumbnails?: { medium?: { url: string }; default?: { url: string } };
      };
    }>;
  };

  if (!searchData.items?.length) { res.json([]); return; }

  // Fetch duration + view count in one batch
  const ids = searchData.items.map((i) => i.id.videoId).join(",");
  const detailUrl =
    `${YOUTUBE_API_BASE}/videos?part=contentDetails,statistics&id=${encodeURIComponent(ids)}&key=${apiKey}`;
  const detailMap = new Map<string, { duration: string | null; viewCount: string | null }>();

  const detailResp = await fetch(detailUrl);
  if (detailResp.ok) {
    const detailData = (await detailResp.json()) as {
      items?: Array<{ id: string; contentDetails: { duration: string }; statistics: { viewCount: string } }>;
    };
    for (const item of detailData.items ?? []) {
      detailMap.set(item.id, {
        duration: item.contentDetails?.duration ?? null,
        viewCount: item.statistics?.viewCount ?? null,
      });
    }
  }

  // Parse ISO 8601 duration (PT1M30S → 90 seconds)
  function parseDurationSec(iso: string | null | undefined): number {
    if (!iso) return Infinity; // unknown duration → keep it
    const m = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
    if (!m) return Infinity;
    return (Number(m[1] ?? 0) * 3600) + (Number(m[2] ?? 0) * 60) + Number(m[3] ?? 0);
  }

  const results = searchData.items
    .map((item) => {
      const d = detailMap.get(item.id.videoId);
      return {
        videoId: item.id.videoId,
        title: decodeHtml(item.snippet.title),
        description: item.snippet.description ?? "",
        thumbnailUrl:
          item.snippet.thumbnails?.medium?.url ??
          item.snippet.thumbnails?.default?.url ??
          `https://i.ytimg.com/vi/${item.id.videoId}/mqdefault.jpg`,
        publishedAt: item.snippet.publishedAt ?? "",
        channelId: item.snippet.channelId ?? "",
        channelName: decodeHtml(item.snippet.channelTitle ?? ""),
        channelThumbnailUrl: null,
        duration: d?.duration ?? null,
        viewCount: d?.viewCount ?? null,
      };
    })
    // Filter out Shorts (≤ 60 seconds) and anything that isn't a type beat
    .filter((v) => parseDurationSec(v.duration) > 60 && isTypeBeatTitle(v.title))
    .slice(0, maxResults);

  res.json(results);
});

// ── Channel page: all of one channel's type beats ───────────────────────────
// Used when a user clicks a channel name on a video card — distinct from
// "/videos", which is the user's own subscribed-channel feed.
router.get("/channel-videos", async (req, res): Promise<void> => {
  const channelId = String(req.query.channelId ?? "").trim();
  if (!channelId) { res.status(400).json({ error: "channelId is required" }); return; }

  let channel;
  try {
    channel = await resolveChannelInfo(channelId);
  } catch (err: any) {
    res.status(404).json({ error: err.message ?? "Channel not found" });
    return;
  }

  const apiKey = getApiKey();
  const pageToken = typeof req.query.pageToken === "string" ? req.query.pageToken : "";
  const searchUrl =
    `${YOUTUBE_API_BASE}/search?part=snippet&channelId=${encodeURIComponent(channelId)}` +
    `&type=video&order=date&maxResults=50&key=${apiKey}` +
    (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "");
  const searchResp = await fetch(searchUrl);
  if (!searchResp.ok) {
    res.status(502).json({ error: `YouTube API error: ${searchResp.status}` });
    return;
  }
  const searchData = (await searchResp.json()) as {
    nextPageToken?: string;
    items?: Array<{
      id: { videoId: string };
      snippet: {
        title: string;
        description: string;
        publishedAt: string;
        thumbnails?: { medium?: { url: string }; default?: { url: string } };
      };
    }>;
  };

  if (!searchData.items?.length) {
    res.json({ channel, videos: [], nextPageToken: searchData.nextPageToken ?? null });
    return;
  }

  const ids = searchData.items.map((i) => i.id.videoId).join(",");
  const detailUrl =
    `${YOUTUBE_API_BASE}/videos?part=contentDetails,statistics&id=${encodeURIComponent(ids)}&key=${apiKey}`;
  const detailMap = new Map<string, { duration: string | null; viewCount: string | null }>();

  const detailResp = await fetch(detailUrl);
  if (detailResp.ok) {
    const detailData = (await detailResp.json()) as {
      items?: Array<{ id: string; contentDetails: { duration: string }; statistics: { viewCount: string } }>;
    };
    for (const item of detailData.items ?? []) {
      detailMap.set(item.id, {
        duration: item.contentDetails?.duration ?? null,
        viewCount: item.statistics?.viewCount ?? null,
      });
    }
  }

  function parseDurationSecLocal(iso: string | null | undefined): number {
    if (!iso) return Infinity;
    const m = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
    if (!m) return Infinity;
    return (Number(m[1] ?? 0) * 3600) + (Number(m[2] ?? 0) * 60) + Number(m[3] ?? 0);
  }

  const videos = searchData.items
    .map((item) => {
      const d = detailMap.get(item.id.videoId);
      return {
        videoId: item.id.videoId,
        title: decodeHtml(item.snippet.title),
        description: item.snippet.description ?? "",
        thumbnailUrl:
          item.snippet.thumbnails?.medium?.url ??
          item.snippet.thumbnails?.default?.url ??
          `https://i.ytimg.com/vi/${item.id.videoId}/mqdefault.jpg`,
        publishedAt: item.snippet.publishedAt ?? "",
        channelId,
        channelName: channel.name,
        channelThumbnailUrl: channel.thumbnailUrl,
        duration: d?.duration ?? null,
        viewCount: d?.viewCount ?? null,
      };
    })
    .filter((v) => parseDurationSecLocal(v.duration) > 60 && isTypeBeatTitle(v.title));

  res.json({ channel, videos, nextPageToken: searchData.nextPageToken ?? null });
});

// ── Similar beats ────────────────────────────────────────────────────────────
// Given a video's own title (already containing "type beat"), search for
// other type beats with overlapping artist/style keywords. Query/response
// shape mirrors "/videos/search" so the frontend can reuse the same Video[]
// rendering path.
router.get("/videos/:videoId/similar", async (req, res): Promise<void> => {
  const { videoId } = req.params;
  const title = typeof req.query.title === "string" ? req.query.title.trim() : "";
  if (!title) { res.json([]); return; }

  const apiKey = getApiKey();
  const maxResults = Math.min(Number(req.query.maxResults ?? 12), 25);
  const fetchCount = Math.min(maxResults * 3, 50);

  const searchUrl =
    `${YOUTUBE_API_BASE}/search?part=snippet&type=video&q=${encodeURIComponent(`${title} type beat`)}` +
    `&maxResults=${fetchCount}&key=${apiKey}`;
  const searchResp = await fetch(searchUrl);
  if (!searchResp.ok) {
    res.status(502).json({ error: `YouTube API error: ${searchResp.status}` });
    return;
  }
  const searchData = (await searchResp.json()) as {
    items?: Array<{
      id: { videoId: string };
      snippet: {
        title: string;
        channelId: string;
        channelTitle: string;
        description: string;
        publishedAt: string;
        thumbnails?: { medium?: { url: string }; default?: { url: string } };
      };
    }>;
  };

  const items = (searchData.items ?? []).filter((i) => i.id.videoId !== videoId);
  if (!items.length) { res.json([]); return; }

  const ids = items.map((i) => i.id.videoId).join(",");
  const detailUrl =
    `${YOUTUBE_API_BASE}/videos?part=contentDetails,statistics&id=${encodeURIComponent(ids)}&key=${apiKey}`;
  const detailMap = new Map<string, { duration: string | null; viewCount: string | null }>();

  const detailResp = await fetch(detailUrl);
  if (detailResp.ok) {
    const detailData = (await detailResp.json()) as {
      items?: Array<{ id: string; contentDetails: { duration: string }; statistics: { viewCount: string } }>;
    };
    for (const item of detailData.items ?? []) {
      detailMap.set(item.id, {
        duration: item.contentDetails?.duration ?? null,
        viewCount: item.statistics?.viewCount ?? null,
      });
    }
  }

  function parseDurationSecLocal(iso: string | null | undefined): number {
    if (!iso) return Infinity;
    const m = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
    if (!m) return Infinity;
    return (Number(m[1] ?? 0) * 3600) + (Number(m[2] ?? 0) * 60) + Number(m[3] ?? 0);
  }

  const results = items
    .map((item) => {
      const d = detailMap.get(item.id.videoId);
      return {
        videoId: item.id.videoId,
        title: decodeHtml(item.snippet.title),
        description: item.snippet.description ?? "",
        thumbnailUrl:
          item.snippet.thumbnails?.medium?.url ??
          item.snippet.thumbnails?.default?.url ??
          `https://i.ytimg.com/vi/${item.id.videoId}/mqdefault.jpg`,
        publishedAt: item.snippet.publishedAt ?? "",
        channelId: item.snippet.channelId ?? "",
        channelName: decodeHtml(item.snippet.channelTitle ?? ""),
        channelThumbnailUrl: null,
        duration: d?.duration ?? null,
        viewCount: d?.viewCount ?? null,
      };
    })
    .filter((v) => parseDurationSecLocal(v.duration) > 60 && isTypeBeatTitle(v.title))
    .slice(0, maxResults);

  res.json(results);
});

export default router;
