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

// A cookie file can also come from a <PLATFORM>_COOKIES variable (Netscape
// cookies.txt text), so logins don't have to live in the repository.
function cookieFileFromEnv(platform) {
  const text = process.env[`${platform.toUpperCase()}_COOKIES`];
  if (!text || !/\t/.test(text)) return null;
  const file = path.join(os.tmpdir(), `snapfetch-${platform}-cookies.txt`);
  fs.writeFileSync(file, text.endsWith("\n") ? text : text + "\n");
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

// yt-dlp gives a playlist for carousels that contain videos.
function playlistResponse(metadata) {
  const items = (metadata.entries || [])
    .filter(Boolean)
    .map((e) => {
      const f =
        (e.formats || []).find((x) => x.url && x.vcodec !== "none" && x.acodec !== "none") ||
        (e.formats || []).find((x) => x.url && x.vcodec !== "none") ||
        (e.url ? e : null);
      return f
        ? { type: "video", url: f.url, thumbnail: e.thumbnail || "", width: f.width || null, height: f.height || null }
        : null;
    })
    .filter(Boolean);
  if (!items.length) return null;
  return instagramResponse({
    items,
    caption: metadata.description || "",
    owner: metadata.uploader || "",
    thumbnail: items[0].thumbnail,
    like_count: metadata.like_count || 0,
  });
}

module.exports = async function downloadMedia(url) {
  const APP_ROOT = process.cwd();

  const COOKIE_FILES = {
    instagram: path.join(APP_ROOT, "cookies", "instagram.txt"),
    facebook: path.join(APP_ROOT, "cookies", "facebook.txt"),
    youtube: path.join(APP_ROOT, "cookies", "youtube.txt"),
    twitter: path.join(APP_ROOT, "cookies", "twitter.txt"),
    linkedin: path.join(APP_ROOT, "cookies", "linkedin.txt"),
    pinterest: path.join(APP_ROOT, "cookies", "pinterest.txt"),
  };

  const isInstagram = /instagram\.com|instagr\.am/i.test(url);
  const isFacebook = /facebook\.com|fb\.watch/i.test(url);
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

  // Instagram posts (/p/) may be photos or carousels, which yt-dlp can't
  // return, so read them with the Instagram extractor first. Reels and IGTV
  // still go to yt-dlp, with the extractor as a fallback when it fails.
  // Stories need a login, so they use the cookie and the Instagram API.
  if (isInstagram && storyTarget(url)) {
    const stories = await getInstagramStories(url, cookieFile);
    return instagramResponse(stories, "story");
  }

  const igPost = isInstagram && /\/p\//i.test(url) && getShortcode(url);
  if (igPost) {
    try {
      const post = await getInstagramPost(url, cookieFile);
      return instagramResponse(post);
    } catch (err) {
      console.log("Instagram extractor failed, trying yt-dlp:", err.message);
    }
  }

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
    if (options.cookies && /<!DOCTYPE|login|rate-limit|Failed to parse JSON/i.test(msg)) {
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
    if (isInstagram && !igPost && getShortcode(url)) {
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
    if (r) return r;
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

  return {
    success: true,

    platform: metadata.extractor || "",

    type: "video",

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
};