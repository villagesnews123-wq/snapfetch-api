// GET /merge?v=<video url>&a=<audio url>&name=<file name>
//
// Facebook keeps its higher qualities (1080p and up) as a picture-only file
// and a separate sound file. This joins them with ffmpeg without re-encoding
// (-c copy, so it is light on CPU) and streams the MP4 to the visitor.
// The video passes through Railway, so it uses Railway bandwidth.

const express = require("express");
const { spawn } = require("child_process");
const router = express.Router();

const MAX_JOBS = Number(process.env.MERGE_MAX_JOBS || 3);
const ALLOWED = /^https:\/\/[a-z0-9.-]+\.(fbcdn\.net|cdninstagram\.com)\//i;
let running = 0;

function cleanName(name, ext = ".mp4") {
  const n = String(name || `video${ext}`).replace(/[^\w.-]/g, "_").slice(0, 120);
  return n.toLowerCase().endsWith(ext) ? n : `${n}${ext}`;
}

// GET /mp3?a=<audio or video url>&name=<file name>: sound only, as MP3.
function mp3Args(ua, a) {
  return [
    "-hide_banner", "-loglevel", "error",
    "-user_agent", ua, "-i", a,
    "-vn", "-c:a", "libmp3lame", "-b:a", "128k",
    "-f", "mp3", "pipe:1",
  ];
}

function mergeArgs(ua, v, a) {
  return [
    "-hide_banner", "-loglevel", "error",
    "-user_agent", ua, "-i", v,
    "-user_agent", ua, "-i", a,
    "-map", "0:v:0", "-map", "1:a:0",
    "-c", "copy",
    "-movflags", "frag_keyframe+empty_moov+default_base_moof",
    "-f", "mp4", "pipe:1",
  ];
}

const mergeRouter = router;
const mp3Router = express.Router();

mergeRouter.get("/", (req, res) => {
  const { v, a } = req.query;
  if (!v || !a || !ALLOWED.test(v) || !ALLOWED.test(a)) {
    return res.status(400).json({ success: false, error: "v and a must be Facebook video links" });
  }
  stream(req, res, (ua) => mergeArgs(ua, v, a), "video/mp4", ".mp4");
});

mp3Router.get("/", (req, res) => {
  const { a } = req.query;
  if (!a || !ALLOWED.test(a)) {
    return res.status(400).json({ success: false, error: "a must be a Facebook video or audio link" });
  }
  stream(req, res, (ua) => mp3Args(ua, a), "audio/mpeg", ".mp3");
});

function stream(req, res, makeArgs, type, ext) {
  if (running >= MAX_JOBS) {
    res.set("Retry-After", "20");
    return res.status(503).json({ success: false, error: "Server busy, please try again shortly" });
  }

  running++;
  const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/138.0 Safari/537.36";
  const ff = spawn("ffmpeg", makeArgs(ua));

  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    running--;
  };

  res.set({
    "Content-Type": type,
    "Content-Disposition": `attachment; filename="${cleanName(req.query.name, ext)}"`,
    "Cache-Control": "no-store",
  });

  let err = "";
  ff.stderr.on("data", (d) => (err += d).length > 2000 && (err = err.slice(-2000)));
  ff.stdout.pipe(res);
  ff.on("error", (e) => {
    console.log("ffmpeg failed to start:", e.message);
    finish();
    if (!res.headersSent) res.status(500).json({ success: false, error: "Merge failed" });
    else res.end();
  });
  ff.on("close", (code) => {
    finish();
    if (code && err) console.log("ffmpeg exit", code, err.trim());
    if (code && !res.headersSent) res.status(502).json({ success: false, error: "Merge failed" });
  });
  // Visitor cancelled: stop ffmpeg.
  res.on("close", () => {
    if (!done) ff.kill("SIGKILL");
  });
}

module.exports = mergeRouter;
module.exports.mp3 = mp3Router;
