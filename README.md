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

Instagram `/p/` posts (photos and carousels) go through `services/instagram.js`
first, which reads the public embed page. Reels, IGTV and all other platforms
go through yt-dlp as before; for Instagram, the extractor is the fallback when
yt-dlp fails.

## Stories and cookies

Instagram story URLs (`/stories/<user>/` for all current stories, or
`/stories/<user>/<id>/` for one) need a logged-in cookie. Each item in `items`
is one story (image or video).

Cookies can come from Railway variables instead of the `cookies/` folder:
`INSTAGRAM_COOKIES`, `FACEBOOK_COOKIES`, `TWITTER_COOKIES`, `LINKEDIN_COOKIES`,
`PINTEREST_COOKIES`, `YOUTUBE_COOKIES`. Each holds the full Netscape
`cookies.txt` text. A variable wins over the file. `INSTAGRAM_COOKIES` may also
be a plain `sessionid=...; csrftoken=...` header for the photo/story extractor.
