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

function cleanName(name) {
  const n = String(name || "video.mp4").replace(/[^\w.-]/g, "_").slice(0, 120);
  return /\.mp4$/i.test(n) ? n : `${n}.mp4`;
}

router.get("/", (req, res) => {
  const { v, a } = req.query;
  if (!v || !a || !ALLOWED.test(v) || !ALLOWED.test(a)) {
    return res.status(400).json({ success: false, error: "v and a must be Facebook video links" });
  }
  if (running >= MAX_JOBS) {
    res.set("Retry-After", "20");
    return res.status(503).json({ success: false, error: "Server busy, please try again shortly" });
  }

  running++;
  const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/138.0 Safari/537.36";
  const ff = spawn("ffmpeg", [
    "-hide_banner", "-loglevel", "error",
    "-user_agent", ua, "-i", v,
    "-user_agent", ua, "-i", a,
    "-map", "0:v:0", "-map", "1:a:0",
    "-c", "copy",
    "-movflags", "frag_keyframe+empty_moov+default_base_moof",
    "-f", "mp4", "pipe:1",
  ]);

  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    running--;
  };

  res.set({
    "Content-Type": "video/mp4",
    "Content-Disposition": `attachment; filename="${cleanName(req.query.name)}"`,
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
});

module.exports = router;
