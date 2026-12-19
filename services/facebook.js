// Facebook helpers: turn every Facebook link shape into one yt-dlp can read,
// and turn yt-dlp's Facebook formats into a clean list of MP4s with sound.

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0 Safari/537.36";

const FB_HOST = /(^|\.)(facebook\.com|fb\.com|fb\.watch|fb\.me)$/i;

function isFacebookUrl(url) {
  try {
    return FB_HOST.test(new URL(url).hostname);
  } catch {
    return /facebook\.com|fb\.watch|fb\.com/i.test(String(url));
  }
}

// Links that only redirect to the real video page.
function isShortLink(u) {
  return (
    /(^|\.)fb\.watch$|(^|\.)fb\.me$|(^|\.)fb\.com$/i.test(u.hostname) ||
    /^l\.facebook\.com$/i.test(u.hostname) ||
    /^\/share\//i.test(u.pathname)
  );
}

const KEEP_PARAMS = ["v", "story_fbid", "id", "video_id", "fbid"];

// m./mbasic./web./mobile./business. -> www., drop tracking parameters.
function normalize(raw) {
  let u;
  try {
    u = new URL(String(raw).trim());
  } catch {
    return String(raw).trim();
  }
  if (/(^|\.)facebook\.com$/i.test(u.hostname)) {
    u.hostname = "www.facebook.com";
  }
  u.protocol = "https:";
  const qs = new URLSearchParams();
  for (const k of KEEP_PARAMS) {
    const v = u.searchParams.get(k);
    if (v) qs.set(k, v);
  }
  u.search = qs.toString() ? `?${qs}` : "";
  u.hash = "";
  return u.toString();
}

// A login wall keeps the real address in ?next=.
function unwrap(loc) {
  try {
    const u = new URL(loc);
    if (/login/i.test(u.pathname) && u.searchParams.get("next")) return u.searchParams.get("next");
    if (/^l\.facebook\.com$/i.test(u.hostname) && u.searchParams.get("u")) return u.searchParams.get("u");
  } catch {}
  return loc;
}

function fromHtml(html) {
  const m =
    html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)/i) ||
    html.match(/<meta[^>]+property=["']og:url["'][^>]+content=["']([^"']+)/i);
  return m ? m[1].replace(/&amp;/g, "&") : null;
}

// fb.watch/xyz, facebook.com/share/v/xyz, /share/r/xyz, fb.com/... -> the
// video page they point to. Falls back to the original link.
async function resolveFacebookUrl(raw) {
  let current;
  try {
    current = new URL(String(raw).trim());
  } catch {
    return String(raw).trim();
  }
  if (!isShortLink(current)) return normalize(current.toString());

  let url = unwrap(current.toString());
  for (let i = 0; i < 6; i++) {
    let res;
    try {
      res = await fetch(url, {
        redirect: "manual",
        headers: { "User-Agent": UA, Accept: "text/html", "Accept-Language": "en-US,en;q=0.9" },
        signal: AbortSignal.timeout(10000),
      });
    } catch (e) {
      console.log("Facebook link resolve failed:", e.message);
      break;
    }
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) {
      url = unwrap(new URL(loc, url).toString());
      if (!isShortLink(new URL(url))) break;
      continue;
    }
    if (res.ok) {
      const found = fromHtml(await res.text());
      if (found) url = unwrap(found);
    }
    break;
  }
  const out = normalize(url);
  console.log("Facebook link resolved:", raw, "->", out);
  return out;
}

// ---------- formats ----------

// Facebook puts details in the base64 "efg" URL parameter, e.g.
// {"vencode_tag":"xpv_progressive.FACEBOOK..C3.720.dash_h264-basic-gen2_720p"}.
function efgTag(url) {
  try {
    const e = new URL(url).searchParams.get("efg");
    if (!e) return "";
    const json = Buffer.from(e.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    return JSON.parse(json).vencode_tag || "";
  } catch {
    return "";
  }
}

// Facebook's own files ("hd"/"sd") come without a real height: yt-dlp puts
// the number from vencode_tag ("...C3.1280.compressed_source"), which is the
// WIDTH, into height. Use the "_720p" suffix when there is one, else find a
// DASH file with the same width, else assume a 16:9 landscape video.
const STD = { 3840: 2160, 2560: 1440, 1920: 1080, 1280: 720, 960: 540, 854: 480, 848: 480, 640: 360, 480: 270, 426: 240, 400: 225 };
function progressiveHeight(f, dash = []) {
  const tag = efgTag(f.url) + " " + (f.url.match(/[?&]tag=([^&]+)/)?.[1] || "");
  const p = tag.match(/_(\d{3,4})p\b/);
  if (p) return +p[1];
  const w = +(tag.match(/\.C\d\.(\d{3,4})\./)?.[1] || f.width || 0);
  if (w) {
    const same = dash.find((d) => d.width === w && d.height);
    if (same) return Math.min(same.width, same.height);
    // Vertical video (Reel): the width is already the short side.
    if (dash.some((d) => d.width && d.height > d.width)) return w;
    return STD[w] || Math.round((w * 9) / 16);
  }
  return f.format_id === "hd" ? 720 : f.format_id === "sd" ? 360 : 0;
}

const isAudioOnly = (f) =>
  !!f.url &&
  ((f.vcodec === "none" && f.acodec !== "none") || /audio/i.test(f.format_note || "") || /^(m4a|aac|mp3|opus)$/i.test(f.ext || ""));
const isVideoOnly = (f) => !!f.url && f.acodec === "none" && f.vcodec !== "none";
const isMuxed = (f) => f.url && !isVideoOnly(f) && !isAudioOnly(f) && f.ext === "mp4";
const shortSide = (f) => (f.width && f.height ? Math.min(f.width, f.height) : f.height || 0);
const isH264 = (f) => /avc|h264/i.test(f.vcodec || "") || /h264/i.test(efgTag(f.url));
const fileName = (id, q) => `facebook-video-${String(id || "video").replace(/[^\w-]/g, "")}-${q}.mp4`;

// One clean list of MP4s that all have sound, best first:
// - Facebook's own "hd"/"sd" files (already have sound, download directly);
// - higher DASH qualities joined with the audio track by our /merge
//   endpoint (only when mergeBase is given).
function facebookDownloads(metadata, mergeBase) {
  const formats = (metadata.formats || []).filter((f) => f.url && !/\.m3u8|\.mpd/i.test(f.url));
  const out = [];
  const seen = new Set();

  const dash = formats.filter(isVideoOnly);
  for (const f of formats.filter(isMuxed)) {
    const h = progressiveHeight(f, dash);
    const key = `p${h}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      quality: `${h}p`,
      height: h,
      ext: "mp4",
      has_audio: true,
      merged: false,
      url: f.url,
      filename: fileName(metadata.id, `${h}p`),
    });
  }

  const bestDirect = Math.max(0, ...out.map((d) => d.height));
  const audio = formats
    .filter(isAudioOnly)
    .sort((a, b) => (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0))[0];

  if (mergeBase && audio) {
    const byHeight = new Map();
    for (const f of formats.filter(isVideoOnly)) {
      const h = shortSide(f);
      if (!h || h <= bestDirect) continue;
      const cur = byHeight.get(h);
      // VP9/AV1 files don't play on older iPhones and some PCs, so only
      // H.264 is joined unless FB_MERGE_ALL_CODECS=1.
      if (!isH264(f) && process.env.FB_MERGE_ALL_CODECS !== "1") continue;
      // Prefer H.264 (plays everywhere), then the higher bitrate.
      const better =
        !cur ||
        (isH264(f) && !isH264(cur)) ||
        (isH264(f) === isH264(cur) && (f.tbr || 0) > (cur.tbr || 0));
      if (better) byHeight.set(h, f);
    }
    for (const [h, f] of byHeight) {
      const name = fileName(metadata.id, `${h}p`);
      const qs = new URLSearchParams({ v: f.url, a: audio.url, name });
      out.push({
        quality: `${h}p`,
        height: h,
        ext: "mp4",
        has_audio: true,
        merged: true,
        vcodec: f.vcodec || "",
        url: `${mergeBase}/merge?${qs}`,
        filename: name,
      });
    }
  }

  out.sort((a, b) => b.height - a.height || Number(a.merged) - Number(b.merged));

  // MP3: the sound track if there is one, else the smallest direct MP4.
  const direct = out.filter((d) => !d.merged);
  const soundSrc = audio ? audio.url : direct.length ? direct[direct.length - 1].url : null;
  const mp3 =
    mergeBase && soundSrc
      ? `${mergeBase}/mp3?${new URLSearchParams({ a: soundSrc, name: `facebook-audio-${String(metadata.id || "video").replace(/[^\w-]/g, "")}.mp3` })}`
      : null;

  return {
    downloads: out,
    audio: audio ? { ext: audio.ext || "m4a", url: audio.url } : null,
    mp3_url: mp3,
  };
}

// Extra details on the raw formats list (only adds fields). `fixed` maps a
// direct file URL to its real height from facebookDownloads.
function annotateFormats(formats, downloads = []) {
  const fixed = new Map(downloads.filter((d) => !d.merged).map((d) => [d.url, d.height]));
  return formats.map((f) => {
    if (/audio/i.test(String(f.quality || ""))) return { ...f, audio_only: true, video_only: false };
    if (fixed.has(f.url)) {
      const h = fixed.get(f.url);
      return { ...f, quality: h, height: h, audio_only: false, video_only: false };
    }
    return { ...f, audio_only: false, video_only: f.has_audio === false };
  });
}

// Expiry of a fbcdn link (the "oe" parameter is a hex Unix time).
function linkExpiry(url) {
  try {
    const oe = new URL(url).searchParams.get("oe");
    return oe ? new Date(parseInt(oe, 16) * 1000).toISOString() : null;
  } catch {
    return null;
  }
}

module.exports = {
  isFacebookUrl,
  resolveFacebookUrl,
  normalize,
  facebookDownloads,
  annotateFormats,
  linkExpiry,
};
