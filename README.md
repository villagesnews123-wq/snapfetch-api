# SnapFetch API

`POST /download` with JSON `{"url": "..."}`.

Every successful response has the fields below. `download` is always the first
media URL, so older clients keep working.

| field | meaning |
|---|---|
| `type` | `video`, `image`, `carousel` or `story` |
| `media_count` | number of entries in `items` |
| `items` | `[{type: "image"\|"video", url, thumbnail, width, height}]`, one per photo, video or carousel slide |
| `download` | URL of the first item (best video for yt-dlp results) |
| `formats` | yt-dlp formats for videos; empty for Instagram photos and carousels |
| `partial` | only present (`true`) when an Instagram carousel could be read only as its first image |

Plus `success`, `platform`, `title`, `description`, `thumbnail`, `duration`,
`uploader`, `view_count`, `like_count`.

All Instagram URLs (reels, posts, carousels, stories) go through yt-dlp with
`ignore_no_formats_error`, so photo posts and photo slides come back with their
largest image instead of failing. `services/instagram.js` is the fallback when
yt-dlp fails. (Instagram answers Railway's own requests with a bot "challenge"
page, but yt-dlp's requests get through.)

## Stories and cookies

Instagram story URLs (`/stories/<user>/` for all current stories, or
`/stories/<user>/<id>/` for one) need a logged-in cookie. Each item in `items`
is one story (image or video).

Cookies can come from Railway variables instead of the `cookies/` folder:
`INSTAGRAM_COOKIES`, `FACEBOOK_COOKIES`, `TWITTER_COOKIES`, `LINKEDIN_COOKIES`,
`PINTEREST_COOKIES`, `YOUTUBE_COOKIES`. Each holds the full Netscape
`cookies.txt` text. A variable wins over the file. `INSTAGRAM_COOKIES` may also
be a plain `sessionid=...; csrftoken=...; ds_user_id=...` line; it is turned
into a cookie file for yt-dlp.

## Profile viewer

`GET /profile?username=natgeo` (or `POST /profile` with `{"username": "..."}`).
The username may be `@natgeo` or a profile link.

Response: `success`, `platform`, `username`, `full_name`, `biography`,
`external_url`, `profile_pic_url`, `is_verified`, `is_private`, `followers`,
`following`, `posts_count`, `has_story`, `source` (`api` or `embed`) and
`posts: [{shortcode, url, type, media_count, thumbnail, caption, taken_at,
like_count, comment_count, view_count}]`.

Without a login cookie it reads the public profile embed: about 6 recent
posts, no biography, `has_story` known. With `INSTAGRAM_COOKIES` set it uses
the logged-in API: 12 posts and the biography (`has_story` is then null). To
download a post, send its `url` to `/download`; for stories send
`https://www.instagram.com/stories/<username>/`.

## Facebook

Every Facebook link shape works: `/watch/?v=`, `/reel/`, `/<page>/videos/`,
`m.`, `web.` and `mbasic.facebook.com`, `story.php`, and the short links
`fb.watch/...`, `facebook.com/share/v/...` and `/share/r/...` (followed to the
real video page first). Tracking parameters are removed.

Facebook responses also carry:

| field | meaning |
|---|---|
| `downloads` | MP4s that all have sound, best first: `[{quality: "1080p", height, ext, has_audio: true, merged, url, filename}]` |
| `audio` | the sound-only track (`{ext, url}`), for MP3/M4A use |
| `expires_at` | when Facebook's links stop working (usually 2 to 5 days) |
| `source_url` | the cleaned link that was read |

Facebook's own HD (usually 720p) and SD files have sound and download straight
from `fbcdn.net` (cross-site downloads are allowed, with or without a referrer).
Higher qualities only exist as picture-only files, so those entries have
`merged: true` and point to `GET /merge?v=&a=&name=`, which joins picture and
sound with ffmpeg (`-c copy`, no re-encoding) and streams the MP4. That stream
uses Railway bandwidth. `MERGE_MAX_JOBS` (default 3) caps joins running at once.
Only H.264 picture files are joined, because many Reels have 1080p only in
VP9/AV1, which older iPhones and some PCs can't play. Set
`FB_MERGE_ALL_CODECS=1` to offer those too.

## Access limits

* CORS: only our sites may call the API from a browser (fhdmp4.com,
  twitterdownload.com, reelsvideo.in and their blogspot addresses). Add more in
  `CORS_ORIGINS` (comma separated), or set `CORS_ORIGINS=*` to open it again.
* Rate limit per visitor IP: `/download` 10 a minute (`RATE_LIMIT_PER_MIN`),
  `/merge` 5 a minute (`MERGE_LIMIT_PER_MIN`). Requests from our Cloudflare
  Workers (`CF-Worker` header in `TRUSTED_WORKERS`, default
  `reelsvideo.in,twitterdownload.com,fhdmp4.com`) are not limited.
* `PUBLIC_URL` (optional) sets the address used in `/merge` links.

## MP3

Facebook responses carry `mp3_url`, a link to `GET /mp3?a=<sound or video url>&name=`,
which turns the sound into a 128 kbps MP3 with ffmpeg and streams it (same
limits as `/merge`).
