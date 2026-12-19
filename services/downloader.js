const youtubedl = require("youtube-dl-exec");
const fs = require("fs");
const path = require("path");
const {
  getInstagramPost,
  getInstagramStories,
  getShortcode,
  storyTarget,
} = require("./instagram");
const os = require("os");
const {
  isFacebookUrl,
  resolveFacebookUrl,
  facebookDownloads,
  annotateFormats,
  linkExpiry,
} = require("./facebook");

// A cookie file can also come from a <PLATFORM>_COOKIES variable (Netscape
// cookies.txt text), so logins don't have to live in the repository.
function cookieFileFromEnv(platform) {
  const text = process.env[`${platform.toUpperCase()}_COOKIES`];
  if (!text || !text.trim()) return null;
  let body = text;
  if (!/\t/.test(text)) {
    // "a=b; c=d" header -> Netscape lines (Instagram only; other sites need the file format)
    if (platform !== "instagram") return null;
    body =
      "# Netscape HTTP Cookie File\n" +
      text
        .split(";")
        .map((p) => p.trim())
        .filter((p) => p.includes("="))
        .map((p) => {
          const i = p.indexOf("=");
          return [".instagram.com", "TRUE", "/", "TRUE", "2147483647", p.slice(0, i).trim(), p.slice(i + 1).trim()].join("\t");
        })
        .join("\n");
  }
  const file = path.join(os.tmpdir(), `snapfetch-${platform}-cookies.txt`);
  fs.writeFileSync(file, body.endsWith("\n") ? body : body + "\n");
  return file;
}

// Shape an Instagram photo / carousel result like the yt-dlp result, plus
// `type` and `items` so a page can list every slide.
function instagramResponse(post, forceType) {
  const first = post.items[0];
  const type =
    forceType ||
    (post.items.length > 1 ? "carousel" : first.type === "video" ? "video" : "image");
  return {
    success: true,
    platform: "Instagram",
    type,
    media_count: post.items.length,
    title: post.caption ? post.caption.split("\n")[0].slice(0, 100) : `Instagram post by ${post.owner}`,
    description: post.caption || "",
    thumbnail: post.thumbnail || first.thumbnail || "",
    duration: 0,
    uploader: post.owner || "",
    view_count: 0,
    like_count: post.like_count || 0,
    download: first.url,
    items: post.items,
    ...(post.partial ? { partial: true } : {}),
    formats: [],
  };
}

// Instagram CDN URLs describe the transform in their stp= parameter, e.g.
// "c26.0.1387.1387a_dst-jpg_e35_s1080x1080" (c... = crop to square) or
// "dst-jpg_e35_p1080x1080" (p... = fit inside, aspect kept). Prefer images
// with no crop, then the largest.
function stpOf(url) {
  try {
    return decodeURIComponent(new URL(url).searchParams.get("stp") || "");
  } catch {
    return "";
  }
}
function isCropped(url) {
  return /(^|_)c\d+\.\d+\.\d+\.\d+/.test(stpOf(url));
}
function imageScore(t) {
  const stp = stpOf(t.url);
  const m = stp.match(/[sp](\d+)x(\d+)/);
  const area = (t.width && t.height ? t.width * t.height : 0) || (m ? +m[1] * +m[2] : 0) || (t.width || 0) * (t.width || 0);
  return (isCropped(t.url) ? 0 : 1e9) + area;
}

// One media item from a yt-dlp entry: its best video, or for a photo (no
// formats) its largest image.
function ytItem(e) {
  const formats = (e.formats || []).filter((x) => x.url && x.vcodec !== "none" && !/dash/i.test(x.format_id || ""));
  const f =
    formats.find((x) => x.acodec !== "none") ||
    formats[0] ||
    (e.formats || []).find((x) => x.url && x.vcodec !== "none");
  const thumbs = (e.thumbnails || []).filter((t) => t.url);
  if (e.thumbnail && !thumbs.some((t) => t.url === e.thumbnail)) thumbs.push({ url: e.thumbnail });
  const bestThumb = thumbs.slice().sort((a, b) => imageScore(b) - imageScore(a))[0];
  const thumbnail = bestThumb?.url || e.thumbnail || "";
  if (f) {
    return { type: "video", url: f.url, thumbnail, width: f.width || null, height: f.height || null };
  }
  if (thumbnail) {
    return { type: "image", url: thumbnail, thumbnail, width: bestThumb?.width || null, height: bestThumb?.height || null };
  }
  return null;
}

// yt-dlp gives a playlist for carousels.
function playlistResponse(metadata) {
  const items = (metadata.entries || []).filter(Boolean).map(ytItem).filter(Boolean);
  if (!items.length) return null;
  return instagramResponse({
    items,
    caption: metadata.description || "",
    owner: metadata.channel || metadata.uploader || "",
    thumbnail: items[0].thumbnail,
    like_count: metadata.like_count || 0,
  });
}

module.exports = async function downloadMedia(url, opts = {}) {
  const APP_ROOT = process.cwd();

  // fb.watch, /share/v/, /share/r/, m.facebook.com ... -> the real video page.
  if (isFacebookUrl(url)) {
    url = await resolveFacebookUrl(url);
  }

  const COOKIE_FILES = {
    instagram: path.join(APP_ROOT, "cookies", "instagram.txt"),
    facebook: path.join(APP_ROOT, "cookies", "facebook.txt"),
    youtube: path.join(APP_ROOT, "cookies", "youtube.txt"),
    twitter: path.join(APP_ROOT, "cookies", "twitter.txt"),
    linkedin: path.join(APP_ROOT, "cookies", "linkedin.txt"),
    pinterest: path.join(APP_ROOT, "cookies", "pinterest.txt"),
  };

  const isInstagram = /instagram\.com|instagr\.am/i.test(url);
  const isFacebook = isFacebookUrl(url);
  const isYoutube = /youtube\.com|youtu\.be/i.test(url);
  const isTwitter = /twitter\.com|x\.com/i.test(url);
  const isLinkedIn = /linkedin\.com/i.test(url);
  const isPinterest = /pinterest\.com/i.test(url);

  let cookieFile = null;

  if (isInstagram) {
    cookieFile = COOKIE_FILES.instagram;
  } else if (isFacebook) {
    cookieFile = COOKIE_FILES.facebook;
  } else if (isYoutube) {
    cookieFile = COOKIE_FILES.youtube;
  } else if (isTwitter) {
    cookieFile = COOKIE_FILES.twitter;
  } else if (isLinkedIn) {
    cookieFile = COOKIE_FILES.linkedin;
  } else if (isPinterest) {
    cookieFile = COOKIE_FILES.pinterest;
  }

  const platformName = isInstagram
    ? "instagram"
    : isFacebook
    ? "facebook"
    : isYoutube
    ? "youtube"
    : isTwitter
    ? "twitter"
    : isLinkedIn
    ? "linkedin"
    : isPinterest
    ? "pinterest"
    : null;
  if (platformName) {
    const envFile = cookieFileFromEnv(platformName);
    if (envFile) cookieFile = envFile;
  }

  console.log("");
  console.log("========================================");
  console.log(
    "Platform :",
    isInstagram
      ? "Instagram"
      : isFacebook
      ? "Facebook"
      : isYoutube
      ? "YouTube"
      : isTwitter
      ? "Twitter"
      : isLinkedIn
      ? "LinkedIn"
      : isPinterest
      ? "Pinterest"
      : "Other"
  );
  console.log("URL      :", url);
  console.log("Cookie   :", cookieFile);
  console.log("Exists   :", cookieFile ? fs.existsSync(cookieFile) : false);
  console.log("========================================");
  console.log("");

  const options = {
    dumpSingleJson: true,

    noWarnings: true,
    noCheckCertificates: true,

    ignoreErrors: false,

    extractorRetries: 10,

    retrySleep: "5",

    socketTimeout: 60,

    // Platform-specific format selection
    format: isYoutube
      ? "bestvideo+bestaudio/best"
      : "bv*+ba/b",

    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/138.0 Safari/537.36",
  };

  if (cookieFile && fs.existsSync(cookieFile)) {
    options.cookies = cookieFile;
  }

  // Photo posts have no video formats; keep the data (images are in
  // thumbnails) instead of failing with "There is no video in this post".
  if (isInstagram) {
    options.ignoreNoFormatsError = true;
  }

  // Instagram posts (/p/) may be photos or carousels, which yt-dlp can't
  // return, so read them with the Instagram extractor first. Reels and IGTV
  // still go to yt-dlp, with the extractor as a fallback when it fails.
  const isStory = isInstagram && !!storyTarget(url);

  console.log("Running yt-dlp...");
  console.log(options);

  let metadata;
  let ytError = null;

  try {
    metadata = await youtubedl(url, options);
    console.log("Metadata loaded successfully.");
  } catch (err) {
    ytError = err;
    console.log("============== YT-DLP ERROR ==============");

    if (err.stdout) console.log(err.stdout);

    if (err.stderr) console.log(err.stderr);

    console.log(err);

    console.log("==========================================");

    // An expired login cookie makes Instagram answer with a login page
    // (yt-dlp: "Failed to parse JSON ... <!DOCTYPE"). Retry once without it.
    const msg = String(err.stderr || err.message || "");
    if (options.cookies && /<!DOCTYPE|login|rate-limit|Failed to parse JSON|429|Too Many|40[13]/i.test(msg)) {
      console.log("Retrying yt-dlp without cookies...");
      try {
        const { cookies, ...noCookies } = options;
        metadata = await youtubedl(url, noCookies);
      } catch (e2) {
        console.log("Retry without cookies failed:", String(e2.stderr || e2.message).slice(0, 300));
      }
    }
  }

  if (!metadata) {
    if (isStory) {
      try {
        return instagramResponse(await getInstagramStories(url, cookieFile), "story");
      } catch (e) {
        console.log("Instagram story fallback failed:", e.message);
      }
    } else if (isInstagram && getShortcode(url)) {
      try {
        return instagramResponse(await getInstagramPost(url, cookieFile));
      } catch (e) {
        console.log("Instagram extractor fallback failed:", e.message);
      }
    }

    throw ytError || new Error("Unable to fetch media.");
  }

  if (metadata._type === "playlist" && !metadata.formats) {
    const r = playlistResponse(metadata);
    if (r) return isStory ? { ...r, type: "story" } : r;
  }

  // Instagram photo post: no formats, image in thumbnails.
  if (isInstagram && !(metadata.formats || []).some((f) => f.url)) {
    const item = ytItem(metadata);
    if (item) {
      return instagramResponse(
        {
          items: [item],
          caption: metadata.description || "",
          owner: metadata.channel || metadata.uploader || "",
          thumbnail: item.thumbnail,
          like_count: metadata.like_count || 0,
        },
        isStory ? "story" : undefined
      );
    }
  }

  const formats = metadata.formats || [];

  const bestVideo =
    formats.find(
      (f) =>
        f.url &&
        f.vcodec !== "none" &&
        f.acodec !== "none"
    ) ||
    formats.find(
      (f) =>
        f.url &&
        f.vcodec !== "none"
    ) ||
    formats.find((f) => f.url);

  if (!bestVideo) {
    throw new Error("No downloadable format found.");
  }

  const result = {
    success: true,

    platform: metadata.extractor || "",

    type: isStory ? "story" : "video",

    media_count: 1,

    title: metadata.title || "",

    description: metadata.description || "",

    thumbnail: metadata.thumbnail || "",

    duration: metadata.duration || 0,

    uploader: metadata.uploader || "",

    view_count: metadata.view_count || 0,

    like_count: metadata.like_count || 0,

    download: bestVideo.url,

    items: [
      {
        type: "video",
        url: bestVideo.url,
        thumbnail: metadata.thumbnail || "",
        width: bestVideo.width || null,
        height: bestVideo.height || null,
      },
    ],

    formats: formats.map((f) => ({
      format_id: f.format_id,
      ext: f.ext,
      quality: f.height || f.format_note,
      width: f.width,
      height: f.height,
      filesize: f.filesize,
      has_audio: f.acodec !== "none",
      url: f.url,
    })),
  };

  // Facebook: a clean list of MP4s with sound (HD/SD direct, plus higher
  // qualities joined by /merge) in `downloads`. Other fields stay as before.
  if (isFacebook) {
    const fb = facebookDownloads(metadata, opts.baseUrl);
    result.formats = annotateFormats(result.formats, fb.downloads);
    result.downloads = fb.downloads;
    result.audio = fb.audio;
    result.mp3_url = fb.mp3_url;
    result.expires_at = linkExpiry(result.download);
    result.source_url = url;
    if (fb.downloads[0] && !fb.downloads[0].merged) {
      result.download = fb.downloads[0].url;
    } else {
      const direct = fb.downloads.find((d) => !d.merged);
      if (direct) result.download = direct.url;
    }
  }

  return result;
};