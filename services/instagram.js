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

// Netscape cookie text -> "a=b; c=d" header.
function netscapeToHeader(text) {
  return String(text)
    .split(/\r?\n/)
      .map((line) => line.replace(/^#HttpOnly_/, ""))
      .filter((line) => line && !line.startsWith("#"))
      .map((line) => line.split("\t"))
      .filter((p) => p.length >= 7 && /instagram\.com$/.test(p[0]))
    .map((p) => `${p[5]}=${p[6]}`)
    .join("; ");
}

// Cookie header from the INSTAGRAM_COOKIES variable (Netscape text, or a
// plain "a=b; c=d" header), else from the cookie file. "" when neither exists.
function cookieHeader(cookieFile) {
  const env = process.env.INSTAGRAM_COOKIES;
  if (env && env.trim()) {
    return /\t/.test(env) ? netscapeToHeader(env) : env.trim();
  }
  if (!cookieFile || !fs.existsSync(cookieFile)) return "";
  try {
    return netscapeToHeader(fs.readFileSync(cookieFile, "utf8"));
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
    const text = await res.text();
    if (res.status !== 200) {
      console.log(`Instagram ${res.status} ${url.split("?")[0]} -> ${res.url.split("?")[0]}`);
    }
    return { status: res.status, text };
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

// The embed's contextJSON, also when the page carries it one escape deeper
// (\"contextJSON\":\"...\").
function embedContext(text) {
  const variants = [text];
  if (text.includes('\\"contextJSON\\"')) {
    variants.push(text.replace(/\\\\/g, "\u0000").replace(/\\"/g, '"').replace(/\u0000/g, "\\"));
  }
  for (const t of variants) {
    const m = t.match(/"contextJSON":"((?:[^"\\]|\\.)*)"/);
    if (!m) continue;
    try {
      return JSON.parse(JSON.parse(`"${m[1]}"`));
    } catch {
      /* try next */
    }
  }
  return null;
}

// What an unreadable page contains, for the Railway logs (no URLs).
function describePage(text) {
  const marks = ["contextJSON", "gql_data", "shortcode_media", "display_url", "image_versions2",
    "EmbeddedMediaImage", "require_login", "not-logged-in", "/accounts/login", "challenge", "Restricted"]
    .filter((k) => text.includes(k));
  const title = (text.match(/<title[^>]*>([^<]{0,80})/) || [])[1] || "";
  const at = text.search(/contextJSON|display_url/);
  const near = at >= 0 ? text.slice(Math.max(0, at - 60), at + 60).replace(/https?:[^"\\\s]+/g, "<url>") : "";
  return `${text.length} bytes, title="${title.trim()}", has=[${marks.join(",")}], near=${JSON.stringify(near)}`;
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
  const context = embedContext(text);
  if (context) {
    const r = valid(findMedia(context, shortcode));
    if (r) return r;
  }
  for (const block of jsonBlocks(text)) {
    const r = valid(findMedia(block, shortcode));
    if (r) return r;
  }

  if (!/EmbeddedMediaImage/.test(text)) {
    console.log(`Instagram embed unreadable: ${describePage(text)}`);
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

// ---------- stories (need a logged-in cookie) ----------

function storyTarget(url) {
  const m = String(url).match(
    /instagram\.com\/stories\/([A-Za-z0-9_.]+)(?:\/(\d+))?/i
  );
  return m ? { username: m[1], storyId: m[2] || null } : null;
}

function apiHeaders(cookies) {
  const csrf = (cookies.match(/csrftoken=([^;]+)/) || [])[1] || "";
  return {
    "X-IG-App-ID": IG_APP_ID,
    "X-CSRFToken": csrf,
    "X-Requested-With": "XMLHttpRequest",
    Referer: "https://www.instagram.com/",
    Cookie: cookies,
  };
}

async function apiJson(url, cookies) {
  const { status, text } = await get(url, apiHeaders(cookies));
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON: usually the login page */
  }
  if (status === 401 || status === 403 || json?.require_login) {
    throw new Error("Instagram login cookie is missing or expired.");
  }
  if (status !== 200 || !json) throw new Error(`Instagram answered ${status}.`);
  return json;
}

// ---------- logged-in lookups with fallbacks ----------
// Instagram rate-limits the web endpoint (www.../web_profile_info) per IP,
// so try the mobile-app API host and other routes before giving up.

const MOBILE_UA =
  "Instagram 361.0.0.46.88 Android (33/13; 420dpi; 1080x2340; samsung; SM-G991B; o1s; exynos2100; en_US; 674675155)";
const MOBILE_APP_ID = "567067343352427";
const userIdCache = new Map();

function mobileHeaders(cookies) {
  return {
    "User-Agent": MOBILE_UA,
    "X-IG-App-ID": MOBILE_APP_ID,
    "X-IG-Capabilities": "3brTvw==",
    "X-IG-Connection-Type": "WIFI",
    Cookie: cookies,
  };
}

async function tryJson(url, headers) {
  const { status, text } = await get(url, headers);
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  if (status !== 200 || !json) {
    console.log(`Instagram lookup ${status} ${url.split("?")[0]}`);
    return null;
  }
  return json;
}

// Full user object (v1 shape or web shape) for a username, or null.
async function lookupUser(username, cookies) {
  const q = encodeURIComponent(username);
  const routes = [
    ["mobile web_profile_info", `https://i.instagram.com/api/v1/users/web_profile_info/?username=${q}`, mobileHeaders(cookies)],
    ["mobile usernameinfo", `https://i.instagram.com/api/v1/users/${q}/usernameinfo/`, mobileHeaders(cookies)],
    ["web web_profile_info", `https://www.instagram.com/api/v1/users/web_profile_info/?username=${q}`, apiHeaders(cookies)],
  ];
  for (const [name, url, headers] of routes) {
    const json = await tryJson(url, headers);
    const u = json?.data?.user || json?.user;
    if (u && (u.id || u.pk)) {
      console.log(`Instagram user lookup: ${name}`);
      userIdCache.set(username, String(u.id || u.pk));
      return u;
    }
  }
  return null;
}

async function lookupUserId(username, cookies) {
  if (userIdCache.has(username)) return userIdCache.get(username);
  // topsearch only returns ids, but is a separate, lightly limited endpoint.
  const u = await lookupUser(username, cookies);
  if (u) return String(u.id || u.pk);
  const s = await tryJson(
    `https://www.instagram.com/web/search/topsearch/?query=${encodeURIComponent(username)}`,
    apiHeaders(cookies)
  );
  const hit = (s?.users || []).map((x) => x.user).find((x) => x?.username?.toLowerCase() === username.toLowerCase());
  if (hit?.pk || hit?.pk_id) {
    userIdCache.set(username, String(hit.pk || hit.pk_id));
    return userIdCache.get(username);
  }
  return null;
}

async function reelsMedia(userId, cookies) {
  const routes = [
    [`https://i.instagram.com/api/v1/feed/reels_media/?reel_ids=${userId}`, mobileHeaders(cookies)],
    [`https://www.instagram.com/api/v1/feed/reels_media/?reel_ids=${userId}`, apiHeaders(cookies)],
  ];
  for (const [url, headers] of routes) {
    const json = await tryJson(url, headers);
    if (json) return json;
  }
  throw new Error("Instagram refused the story request (rate limit). Try again in a few minutes.");
}

// Returns the user's current stories, or the one story when the URL names it.
async function getInstagramStories(url, cookieFile) {
  const target = storyTarget(url);
  if (!target) throw new Error("Not an Instagram story URL.");
  const cookies = cookieHeader(cookieFile);
  if (!/sessionid=/.test(cookies)) {
    throw new Error("Stories need an Instagram login cookie (INSTAGRAM_COOKIES).");
  }

  const userId = await lookupUserId(target.username.toLowerCase(), cookies);
  if (!userId) throw new Error("Instagram user not found, or Instagram is rate-limiting. Try again in a few minutes.");

  const feed = await reelsMedia(userId, cookies);
  const reel = feed?.reels?.[userId] || feed?.reels_media?.[0];
  let media = reel?.items || [];
  if (target.storyId) {
    const one = media.filter((m) => String(m.pk) === target.storyId || String(m.id).startsWith(target.storyId));
    if (one.length) media = one;
  }
  if (!media.length) throw new Error("This user has no active stories.");

  const items = media.map((m) => fromV1(m).items[0]).filter((i) => i && i.url);
  return {
    items,
    caption: "",
    owner: target.username,
    thumbnail: items[0]?.thumbnail || "",
    like_count: 0,
    source: "stories",
  };
}

// ---------- profile viewer ----------

function profileUsername(input) {
  const s = String(input || "").trim();
  const m = s.match(/instagram\.com\/([A-Za-z0-9_.]+)/i);
  const name = (m ? m[1] : s).replace(/^@/, "");
  if (!/^[A-Za-z0-9_.]{1,30}$/.test(name)) return null;
  if (/^(p|reel|reels|tv|stories|explore|accounts)$/i.test(name)) return null;
  return name.toLowerCase();
}

// One post card for the profile grid, from a GraphQL node.
function postCard(n) {
  const kids = n.edge_sidecar_to_children?.edges?.length || 0;
  return {
    shortcode: n.shortcode,
    url: `https://www.instagram.com/p/${n.shortcode}/`,
    type: kids ? "carousel" : n.is_video ? "video" : "image",
    media_count: kids || 1,
    thumbnail: n.display_url || n.thumbnail_src || "",
    caption: n.edge_media_to_caption?.edges?.[0]?.node?.text || "",
    taken_at: n.taken_at_timestamp || null,
    like_count: n.edge_liked_by?.count ?? n.edge_media_preview_like?.count ?? null,
    comment_count: n.edge_media_to_comment?.count ?? null,
    view_count: n.video_view_count ?? null,
  };
}

// Logged-in API: full profile with bio and 12 recent posts.
async function profileViaApi(username, cookies) {
  const u = await lookupUser(username, cookies);
  if (!u) return null;
  const web = !!u.edge_followed_by;
  let posts = [];
  if (web) {
    posts = (u.edge_owner_to_timeline_media?.edges || []).map((e) => postCard(e.node));
  } else if (!u.is_private) {
    // usernameinfo has no posts: fetch the 12 latest from the user feed.
    const feed = await tryJson(
      `https://i.instagram.com/api/v1/feed/user/${u.pk || u.id}/?count=12`,
      mobileHeaders(cookies)
    );
    posts = (feed?.items || []).map((m) => {
      const v = fromV1(m);
      const kids = m.carousel_media?.length || 0;
      return {
        shortcode: m.code,
        url: `https://www.instagram.com/p/${m.code}/`,
        type: kids ? "carousel" : m.video_versions ? "video" : "image",
        media_count: kids || 1,
        thumbnail: v.items[0]?.thumbnail || "",
        caption: m.caption?.text || "",
        taken_at: m.taken_at || null,
        like_count: m.like_count ?? null,
        comment_count: m.comment_count ?? null,
        view_count: m.play_count ?? m.view_count ?? null,
      };
    });
  }
  return {
    username: u.username,
    full_name: u.full_name || "",
    biography: u.biography || "",
    external_url: u.external_url || "",
    profile_pic_url: u.hd_profile_pic_url_info?.url || u.profile_pic_url_hd || u.profile_pic_url || "",
    is_verified: !!u.is_verified,
    is_private: !!u.is_private,
    followers: u.edge_followed_by?.count ?? u.follower_count ?? null,
    following: u.edge_follow?.count ?? u.following_count ?? null,
    posts_count: u.edge_owner_to_timeline_media?.count ?? u.media_count ?? null,
    has_story: null,
    posts: u.is_private ? [] : posts,
    source: "api",
  };
}

// Logged-out: the profile embed page has counts, picture and ~6 recent posts.
async function profileViaEmbed(username) {
  const { status, text } = await get(
    `https://www.instagram.com/${username}/embed/`,
    { Accept: "text/html" }
  );
  if (status !== 200) return null;
  const c = embedContext(text)?.context;
  if (!c) console.log(`Instagram profile embed unreadable: ${describePage(text)}`);
  if (!c || !c.username) return null;
  return {
    username: c.username,
    full_name: c.full_name || "",
    biography: "",
    external_url: "",
    profile_pic_url: c.profile_pic_url || "",
    is_verified: !!(c.is_verified || c.verified),
    is_private: !c.graphql_media?.length && !!c.posts_count,
    followers: c.followers_count ?? null,
    following: null,
    posts_count: c.posts_count ?? null,
    has_story: c.has_public_story ?? null,
    posts: (c.graphql_media || [])
      .map((m) => m.shortcode_media || m.node || m)
      .filter((n) => n && n.shortcode)
      .map(postCard),
    source: "embed",
  };
}

// The profile page's description meta has the "following" count.
async function followingFromPage(username) {
  try {
    const { status, text } = await get(`https://www.instagram.com/${username}/`, {
      Accept: "text/html",
    });
    if (status !== 200) return null;
    const d = (text.match(/<meta property="og:description" content="([^"]+)"/) || [])[1];
    const m = d && unescapeHtml(d).match(/([\d.,]+[KMB]?) Following/i);
    if (!m) return null;
    const n = parseFloat(m[1].replace(/,/g, ""));
    const mult = { K: 1e3, M: 1e6, B: 1e9 }[m[1].slice(-1).toUpperCase()] || 1;
    return Math.round(n * mult);
  } catch {
    return null;
  }
}

async function getInstagramProfile(input, cookieFile) {
  const username = profileUsername(input);
  if (!username) throw new Error("Enter an Instagram username or profile link.");
  const cookies = cookieHeader(cookieFile);

  if (/sessionid=/.test(cookies)) {
    try {
      const p = await profileViaApi(username, cookies);
      if (p) return p;
    } catch (err) {
      console.log("Profile API failed, trying embed:", err.message);
    }
  }
  const p = await profileViaEmbed(username);
  if (!p) throw new Error("Profile not found, or Instagram blocked the request.");
  if (p.following == null) p.following = await followingFromPage(username);
  return p;
}

module.exports = {
  getInstagramProfile,
  profileUsername,
  getInstagramPost,
  getInstagramStories,
  getShortcode,
  storyTarget,
  findMedia,
};
