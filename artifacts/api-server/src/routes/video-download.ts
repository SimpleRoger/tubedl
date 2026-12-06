import { Router, type IRouter, type Request, type Response } from "express";
import { spawn } from "child_process";
import { randomUUID } from "crypto";
import path from "path";
import fs from "fs";
import os from "os";
import { logger } from "../lib/logger";
import { getYtdlpBin, YTDLP_CACHE_DIR, FFMPEG_DIR, ffmpegArgs, cookieArgs } from "../lib/ytdlp";
import { analyzeAudioFile, filenamePrefix, fetchTagsFromMetadata, type AudioAnalysis } from "../lib/audio-analysis";
import { tunelioEnabled, tunelioCreate, downloadTunnelUrl } from "../lib/tunelio";
import { isTypeBeatTitle } from "../lib/type-beat";

const router: IRouter = Router();

// ── Job store ────────────────────────────────────────────────────────────────
interface DlJob {
  status: "running" | "done" | "error";
  pct: number;
  message: string;
  fileId?: string;
  filename?: string;
  error?: string;
  startedAt: number;
  format: "mp4" | "mp3";
}

const jobs = new Map<string, DlJob>();
const files = new Map<string, string>();

// Auto-expire jobs + temp files after 60 minutes
setInterval(() => {
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const [id, job] of jobs) {
    if (job.startedAt < cutoff) {
      if (job.fileId) {
        const fp = files.get(job.fileId);
        if (fp) { try { fs.unlinkSync(fp); } catch {} }
        files.delete(job.fileId);
      }
      jobs.delete(id);
    }
  }
}, 10 * 60 * 1000);

// ── Quality / format selection ───────────────────────────────────────────────
const FORMAT_1080 = [
  "bestvideo[height<=1080]+bestaudio",
  "bestvideo[height<=1080]+bestaudio[ext=m4a]",
  "bestvideo+bestaudio",
  "best",
].join("/");

// ── Proxy helpers ────────────────────────────────────────────────────────────
const COOKIE_PHRASES = [
  "sign in to confirm", "confirm you're not a bot", "use --cookies",
  "authentication. see https://github.com/yt-dlp",
];

const BOT_PHRASES = [
  "429", "403", "blocked", "nsig", "sabr",
  "http error 407", "proxy",
];

function needsCookies(text: string): boolean {
  const lower = text.toLowerCase();
  return COOKIE_PHRASES.some((p) => lower.includes(p));
}

function isRetryable(text: string): boolean {
  const lower = text.toLowerCase();
  return BOT_PHRASES.some((p) => lower.includes(p));
}

function friendlyError(raw: string): string {
  if (needsCookies(raw)) {
    return "YouTube requires sign-in verification for this video. Add your YouTube cookies via the YTDLP_COOKIES secret to fix this.";
  }
  if (raw.toLowerCase().includes("private video")) {
    return "This video is private and cannot be downloaded.";
  }
  if (raw.toLowerCase().includes("video unavailable")) {
    return "This video is unavailable (deleted, region-locked, or age-restricted).";
  }
  return raw;
}

function getProxyList(): Array<string | null> {
  const raw = process.env.YTDLP_PROXY_LIST?.trim() ?? "";
  const proxies: string[] = raw
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);

  for (let i = proxies.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [proxies[i], proxies[j]] = [proxies[j], proxies[i]];
  }

  const unique = [...new Set(proxies)].slice(0, 3);
  return [...unique, null];
}

// ── Download worker ──────────────────────────────────────────────────────────
async function spawnDownload(
  ytdlpBin: string,
  extraArgs: string[],
  outTemplate: string,
  url: string,
  sectionArgs: string[],
  formatArgs: string[],
  onProgress: (pct: number, merging: boolean) => void,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(ytdlpBin, [
      "--cache-dir", YTDLP_CACHE_DIR,
      "--no-playlist",
      // ios player client is far less restricted than web/web_embedded on
      // datacenter IPs — it uses YouTube's mobile API which has weaker bot
      // detection. Fall back through mweb and web_embedded if needed.
      "--extractor-args", "youtube:player_client=android,ios,tv_embedded,web_embedded;player_js_variant=tv",
      ...extraArgs,
      ...ffmpegArgs(),
      ...formatArgs,
      "--output", outTemplate,
      "--progress",
      "--newline",
      ...sectionArgs,
      ...cookieArgs(),
      url,
    ]);

    const lines: string[] = [];

    const handleText = (text: string) => {
      lines.push(text.trim());
      const m = text.match(/\[download\]\s+([\d.]+)%/);
      if (m) {
        onProgress(Math.round(parseFloat(m[1])), false);
      } else if (text.includes("[Merger]") || text.includes("[ffmpeg]") || text.includes("[ExtractAudio]")) {
        onProgress(97, true);
      }
    };

    child.stderr.on("data", (buf: Buffer) => handleText(buf.toString()));
    child.stdout.on("data", (buf: Buffer) => handleText(buf.toString()));

    child.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        const detail = lines.filter(Boolean).slice(-8).join(" | ");
        const err = new Error(`yt-dlp exited ${code}: ${detail}`);
        (err as any).retryable = isRetryable(detail);
        reject(err);
      }
    });
    child.on("error", reject);
  });
}

/** Detects BPM/key, renames the file accordingly, and marks the job done. */
async function finalizeDownloadedFile(
  job: DlJob,
  videoId: string,
  tmpDir: string,
  outFile: string,
): Promise<void> {
  let filePath = path.join(tmpDir, outFile);
  let filename = outFile;

  job.message = "Detecting BPM/key…";
  // Creators sometimes state the exact BPM/key in the description — more
  // accurate than audio analysis, so check it first and only analyze the
  // actual audio for whichever field (if any) wasn't stated there.
  const fromMetadata = await fetchTagsFromMetadata(videoId);
  let analysis: AudioAnalysis = fromMetadata;
  if (!fromMetadata.bpm || !fromMetadata.key) {
    const fromAudio = await analyzeAudioFile(filePath);
    analysis = {
      bpm: fromMetadata.bpm ?? fromAudio.bpm,
      key: fromMetadata.key ?? fromAudio.key,
    };
  }
  const prefix = filenamePrefix(analysis);
  if (prefix) {
    const renamed = path.join(tmpDir, `${prefix}${filename}`);
    fs.renameSync(filePath, renamed);
    filePath = renamed;
    filename = path.basename(renamed);
  }

  const fileId = randomUUID();
  files.set(fileId, filePath);

  job.status = "done";
  job.pct = 100;
  job.message = "Ready to download";
  job.fileId = fileId;
  job.filename = filename;
}

/**
 * Last-resort fallback when yt-dlp hits YouTube's bot-check wall on every
 * proxy attempt. Costs Tunelio credits, so only called after yt-dlp has
 * actually exhausted its own (free) retries — never the default path.
 * Doesn't support clips (Tunelio's clip feature is progressive-mp4-only).
 */
async function tryTunelioFallback(
  job: DlJob,
  videoId: string,
  format: "mp4" | "mp3",
): Promise<boolean> {
  if (!tunelioEnabled()) return false;

  const url = `https://www.youtube.com/watch?v=${videoId}`;
  const quality = format === "mp3" ? "mp3" : "1080p";

  job.message = "Falling back to Tunelio…";
  job.pct = 10;

  const created = await tunelioCreate(url, quality);
  if (!created) return false;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tubefeed-tunelio-"));
  const safeFilename = path.basename(created.filename) || `${videoId}.${format}`;
  const destPath = path.join(tmpDir, safeFilename);

  job.message = "Downloading via Tunelio…";
  job.pct = 50;
  const ok = await downloadTunnelUrl(created.url, destPath);
  if (!ok) {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    return false;
  }

  await finalizeDownloadedFile(job, videoId, tmpDir, safeFilename);
  return true;
}

async function runDownload(
  jobId: string,
  videoId: string,
  title: string,
  format: "mp4" | "mp3",
  startTime?: string,
  endTime?: string,
) {
  const job = jobs.get(jobId)!;
  const isClip = Boolean(startTime || endTime);

  const url = `https://www.youtube.com/watch?v=${videoId}`;
  const sectionArgs: string[] = [];
  if (isClip) {
    const start = startTime?.trim() || "0";
    const end   = endTime?.trim()   || "inf";
    sectionArgs.push("--download-sections", `*${start}-${end}`);
    sectionArgs.push("--force-keyframes-at-cuts");
  }

  // Build format-specific yt-dlp args
  const isMp3 = format === "mp3";
  const formatArgs = isMp3
    ? ["-x", "--audio-format", "mp3", "--audio-quality", "5"]
    : ["--format", FORMAT_1080, "--merge-output-format", "mp4"];
  const ext = isMp3 ? "mp3" : "mp4";

  const proxyList = getProxyList();
  let lastErr: Error | null = null;

  for (let attempt = 0; attempt < proxyList.length; attempt++) {
    const proxy = proxyList[attempt];
    const isLastAttempt = attempt === proxyList.length - 1;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tubefeed-vdl-"));

    if (attempt > 0) {
      job.message = proxy
        ? `Retrying with different proxy… (${attempt + 1}/${proxyList.length})`
        : "Retrying direct connection…";
      job.pct = 0;
    }

    const extraArgs = proxy ? ["--proxy", proxy] : [];
    const outTemplate = isMp3
      ? path.join(tmpDir, "%(title)s.%(ext)s")
      : path.join(tmpDir, "%(title)s [%(height)sp].%(ext)s");

    try {
      await spawnDownload(
        getYtdlpBin(),
        extraArgs,
        outTemplate,
        url,
        sectionArgs,
        formatArgs,
        (pct, merging) => {
          if (merging) {
            job.pct = 97;
            job.message = isMp3 ? "Converting to MP3…" : "Merging audio + video…";
          } else {
            job.pct = Math.min(pct, 95);
            job.message = `Downloading… ${pct}%`;
          }
        },
      );

      const outFiles = fs.readdirSync(tmpDir).filter((f) => f.endsWith(`.${ext}`));
      if (!outFiles.length) {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
        throw new Error("Download produced no output file");
      }

      await finalizeDownloadedFile(job, videoId, tmpDir, outFiles[0]);
      return;
    } catch (err: any) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
      lastErr = err;
      const retryable = err.retryable !== false;
      logger.warn({ videoId, format, attempt, proxy: proxy ?? "direct", err: err.message }, "download attempt failed");

      if (!retryable && !isLastAttempt) continue;
      if (isLastAttempt) break;
    }
  }

  // Last resort: Tunelio (paid, so only tried once yt-dlp has genuinely
  // failed, and only for bot-check-style errors, not permanent ones like a
  // private/deleted video, where Tunelio would fail identically).
  if (!isClip && lastErr && needsCookies(lastErr.message)) {
    logger.warn({ videoId, format }, "yt-dlp exhausted — trying Tunelio fallback");
    const ok = await tryTunelioFallback(job, videoId, format);
    if (ok) return;
  }

  logger.error({ videoId, format, err: lastErr }, "video download failed after all attempts");
  job.status = "error";
  job.error = friendlyError(lastErr?.message ?? "Download failed");
}

// ── Type-beat gate ───────────────────────────────────────────────────────────
// The client-supplied `title` can't be trusted (devtools/direct API calls can
// send anything), so re-check the real YouTube title server-side via oEmbed
// (no API key / quota needed) before a download is allowed to start.
async function fetchRealTitle(videoId: string): Promise<string | null> {
  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(
      `https://www.youtube.com/watch?v=${videoId}`,
    )}&format=json`;
    const resp = await fetch(oembedUrl);
    if (!resp.ok) return null;
    const data = (await resp.json()) as { title?: string };
    return data.title ?? null;
  } catch {
    return null;
  }
}

// ── Routes ───────────────────────────────────────────────────────────────────

router.post("/video-download", async (req: Request, res: Response): Promise<void> => {
  const { videoId, title, format, startTime, endTime } = req.body ?? {};
  if (!videoId || typeof videoId !== "string") {
    res.status(400).json({ error: "videoId is required" });
    return;
  }

  const realTitle = await fetchRealTitle(videoId);
  if (!isTypeBeatTitle(realTitle)) {
    res.status(403).json({ error: "Only type beat videos can be downloaded." });
    return;
  }

  const dlFormat: "mp4" | "mp3" = format === "mp3" ? "mp3" : "mp4";
  const isClip = Boolean(startTime || endTime);

  const jobId = randomUUID();
  const job: DlJob = {
    status: "running",
    pct: 0,
    format: dlFormat,
    message: isClip
      ? `Preparing clip ${startTime ?? "0:00"}–${endTime ?? "end"}…`
      : `Starting ${dlFormat.toUpperCase()} download…`,
    startedAt: Date.now(),
  };
  jobs.set(jobId, job);

  runDownload(jobId, videoId, title ?? videoId, dlFormat, startTime, endTime).catch(() => {});

  res.json({ jobId });
});

router.get("/video-download/job/:jobId", (req: Request, res: Response): void => {
  const job = jobs.get(req.params.jobId);
  if (!job) { res.status(404).json({ error: "Job not found" }); return; }
  res.json({
    status: job.status,
    pct: job.pct,
    message: job.message,
    fileId: job.fileId,
    filename: job.filename,
    error: job.error,
    format: job.format,
  });
});

router.get("/video-download/file/:fileId", (req: Request, res: Response): void => {
  const filePath = files.get(req.params.fileId);
  if (!filePath || !fs.existsSync(filePath)) {
    res.status(404).json({ error: "File not found or expired" });
    return;
  }

  const stat = fs.statSync(filePath);
  const filename = path.basename(filePath);
  const isMp3 = filename.endsWith(".mp3");

  res.setHeader("Content-Type", isMp3 ? "audio/mpeg" : "video/mp4");
  res.setHeader("Content-Length", stat.size);
  res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(filename)}"`);
  res.setHeader("Accept-Ranges", "bytes");

  const rangeHeader = req.headers.range;
  if (rangeHeader && stat.size > 0) {
    const m = rangeHeader.match(/bytes=(\d*)-(\d*)/);
    if (m) {
      const start = m[1] ? parseInt(m[1], 10) : 0;
      const end   = m[2] ? Math.min(parseInt(m[2], 10), stat.size - 1) : stat.size - 1;
      res.status(206);
      res.setHeader("Content-Range", `bytes ${start}-${end}/${stat.size}`);
      res.setHeader("Content-Length", String(end - start + 1));
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }
  }

  fs.createReadStream(filePath).pipe(res);
});

export default router;
