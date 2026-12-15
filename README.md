# SnapFetch API

`POST /download` with JSON `{"url": "..."}`.

Every successful response has the fields below. `download` is always the first
media URL, so older clients keep working.

| field | meaning |
|---|---|
| `type` | `video`, `image` or `carousel` |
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
