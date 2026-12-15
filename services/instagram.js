// Instagram photo / carousel extractor.
//
// yt-dlp only returns videos, so photo posts fail with "There is no video in
// this post" and carousels lose their images. This module reads the post the
// same way a logged-out browser does and returns every image and video in it.
//
// It tries three sources in turn, because Instagram changes them often:
//   1. the embed page (/p/<code>/embed/captioned/), whose contextJSON holds the
//      full post with every carousel slide. Works logged out (checked Dec 2026).
//   2. the GraphQL endpoint the web app uses (xdt_shortcode_media). Logged out
//      it answers 401 "require_login", so it only helps with a valid cookie.
//   3. the post page's embedded JSON (xig_polaris_media / v1 media items).
// When all fail but the embed showed one image, that image is returned with
// partial: true.

const fs = require("fs");

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0 Safari/537.36";
const IG_APP_ID = "936619743392459";
const POST_DOC_ID = process.env.IG_POST_DOC_ID || "8845758582119845";
const TIMEOUT_MS = 15000;

function getShortcode(url) {
  const m = String(url).match(
    /instagram\.com\/(?:[A-Za-z0-9_.]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i
  );
  return m ? m[1] : null;
}

// Netscape cookie file -> "a=b; c=d" header. Returns "" when there is no file.
function cookieHeader(cookieFile) {
  if (!cookieFile || !fs.existsSync(cookieFile)) return "";
  try {
    return fs
      .readFileSync(cookieFile, "utf8")
      .split(/\r?\n/)
      .map((line) => line.replace(/^#HttpOnly_/, ""))
      .filter((line) => line && !line.startsWith("#"))
      .map((line) => line.split("\t"))
      .filter((p) => p.length >= 7 && /instagram\.com$/.test(p[0]))
      .map((p) => `${p[5]}=${p[6]}`)
      .join("; ");
  } catch {
    return "";
  }
}

async function get(url, headers = {}, init = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      redirect: "follow",
      ...init,
      headers: {
        "User-Agent": UA,
        "Accept-Language": "en-US,en;q=0.9",
        ...headers,
      },
      signal: ctrl.signal,
    });
    return { status: res.status, text: await res.text() };
  } finally {
    clearTimeout(t);
  }
}

function unescapeHtml(s) {
  return String(s)
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

// ---------- normalising the two media shapes Instagram uses ----------

// GraphQL shape: display_url, video_url, is_video, edge_sidecar_to_children
function fromGraphql(node) {
  const one = (n) => ({
    type: n.is_video ? "video" : "image",
    url: n.is_video ? n.video_url : n.display_url,
    thumbnail: n.display_url || n.thumbnail_src || "",
    width: n.dimensions?.width || null,
    height: n.dimensions?.height || null,
  });
  const children = node.edge_sidecar_to_children?.edges;
  const items = children?.length
    ? children.map((e) => one(e.node))
    : [one(node)];
  return {
    items,
    caption: node.edge_media_to_caption?.edges?.[0]?.node?.text || "",
    owner: node.owner?.username || "",
    thumbnail: node.display_url || "",
    like_count: node.edge_media_preview_like?.count || 0,
  };
}

// v1 API shape: image_versions2.candidates, video_versions, carousel_media
function fromV1(media) {
  const best = (list) =>
    (list || []).slice().sort((a, b) => (b.width || 0) - (a.width || 0))[0];
  const one = (m) => {
    const img = best(m.image_versions2?.candidates);
    const vid = best(m.video_versions);
    return {
      type: vid ? "video" : "image",
      url: vid ? vid.url : img?.url,
      thumbnail: img?.url || "",
      width: (vid || img)?.width || m.original_width || null,
      height: (vid || img)?.height || m.original_height || null,
    };
  };
  const items = media.carousel_media?.length
    ? media.carousel_media.map(one)
    : [one(media)];
  return {
    items,
    caption: media.caption?.text || "",
    owner: media.user?.username || media.owner?.username || "",
    thumbnail: items[0]?.thumbnail || "",
    like_count: media.like_count || 0,
  };
}

// Walk any parsed JSON and return the first object that looks like a post.
function findMedia(root, shortcode) {
  const seen = new Set();
  const stack = [root];
  while (stack.length) {
    const o = stack.pop();
    if (!o || typeof o !== "object" || seen.has(o)) continue;
    seen.add(o);
    const codeOk =
      !shortcode || o.shortcode === shortcode || o.code === shortcode;
    if (codeOk && (o.display_url || o.edge_sidecar_to_children)) {
      return fromGraphql(o);
    }
    if (codeOk && (o.image_versions2 || o.carousel_media)) {
      return fromV1(o);
    }
    for (const k in o) stack.push(o[k]);
  }
  return null;
}

function valid(result) {
  if (!result) return null;
  result.items = result.items.filter((i) => i.url);
  return result.items.length ? result : null;
}

// ---------- the three sources ----------

async function viaGraphql(shortcode, cookies) {
  const body = new URLSearchParams({
    doc_id: POST_DOC_ID,
    variables: JSON.stringify({
      shortcode,
      fetch_tagged_user_count: null,
      hoisted_comment_id: null,
      hoisted_reply_id: null,
    }),
  });
  const csrf = (cookies.match(/csrftoken=([^;]+)/) || [])[1] || "missing";
  const { status, text } = await get(
    "https://www.instagram.com/graphql/query",
    {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-IG-App-ID": IG_APP_ID,
      "X-CSRFToken": csrf,
      "X-Requested-With": "XMLHttpRequest",
      Referer: `https://www.instagram.com/p/${shortcode}/`,
      ...(cookies ? { Cookie: cookies } : {}),
    },
    { method: "POST", body }
  );
  if (status !== 200) return null;
  const json = JSON.parse(text);
  const node = json?.data?.xdt_shortcode_media || json?.data?.shortcode_media;
  return node ? valid(fromGraphql(node)) : null;
}

function jsonBlocks(html) {
  const out = [];
  const re = /<script type="application\/json"[^>]*>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(html))) {
    if (!/image_versions2|display_url|carousel_media/.test(m[1])) continue;
    try {
      out.push(JSON.parse(m[1]));
    } catch {
      /* skip */
    }
  }
  return out;
}

async function viaPostPage(shortcode, cookies) {
  const { status, text } = await get(
    `https://www.instagram.com/p/${shortcode}/`,
    {
      Accept: "text/html",
      "Sec-Fetch-Mode": "navigate",
      ...(cookies ? { Cookie: cookies } : {}),
    }
  );
  if (status !== 200) return null;
  for (const block of jsonBlocks(text)) {
    const r = valid(findMedia(block, shortcode));
    if (r) return r;
  }
  return null;
}

async function viaEmbed(shortcode) {
  const { status, text } = await get(
    `https://www.instagram.com/p/${shortcode}/embed/captioned/`,
    { Accept: "text/html" }
  );
  if (status !== 200) return null;

  // Newer embeds carry the full post as an escaped JSON string ("gql_data").
  const ctx = text.match(/"contextJSON":"((?:[^"\\]|\\.)*)"/);
  if (ctx) {
    try {
      const context = JSON.parse(JSON.parse(`"${ctx[1]}"`));
      const r = valid(findMedia(context, shortcode));
      if (r) return r;
    } catch {
      /* fall through */
    }
  }
  for (const block of jsonBlocks(text)) {
    const r = valid(findMedia(block, shortcode));
    if (r) return r;
  }

  // Last resort: the single image shown in the embed (first slide only).
  const tag = (text.match(/<img[^>]*class="EmbeddedMediaImage"[^>]*>/) || [])[0];
  const src = tag && (tag.match(/\ssrc="([^"]+)"/) || [])[1];
  if (src) {
    // srcset lists sizes as "url 640w,url 1080w"; take the widest.
    const set = (tag.match(/srcset="([^"]+)"/) || [])[1];
    const widest = set
      ? unescapeHtml(set)
          .split(",")
          .map((p) => p.trim().split(/\s+/))
          .sort((a, b) => parseInt(b[1]) - parseInt(a[1]))[0][0]
      : null;
    const url = widest || unescapeHtml(src);
    const owner = (text.match(/class="UsernameText">([^<]+)</) || [])[1] || "";
    return {
      items: [{ type: "image", url, thumbnail: url, width: null, height: null }],
      caption: "",
      owner,
      thumbnail: url,
      like_count: 0,
      partial: true,
    };
  }
  return null;
}

async function getInstagramPost(url, cookieFile) {
  const shortcode = getShortcode(url);
  if (!shortcode) throw new Error("Not an Instagram post URL.");
  const cookies = cookieHeader(cookieFile);

  // The embed page works without a login and holds the whole post for most
  // posts. When it only gives the first slide, try the logged-in sources.
  let partial = null;
  const sources = [
    ["embed", () => viaEmbed(shortcode)],
    ["graphql", () => viaGraphql(shortcode, cookies)],
    ["page", () => viaPostPage(shortcode, cookies)],
  ];
  for (const [name, run] of sources) {
    try {
      const r = await run();
      if (r && !r.partial) {
        console.log(`Instagram extractor: ${name} -> ${r.items.length} item(s)`);
        return { ...r, shortcode, source: name };
      }
      if (r && !partial) partial = { ...r, shortcode, source: name };
    } catch (err) {
      console.log(`Instagram extractor ${name} failed:`, err.message);
    }
  }
  if (partial) return partial;
  throw new Error("Could not read this Instagram post. It may be private or deleted.");
}

module.exports = { getInstagramPost, getShortcode, findMedia };
