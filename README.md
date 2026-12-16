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
