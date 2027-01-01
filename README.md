# FilesFlix

Self-hosted, local-network media streaming with an OTT-style experience. Point it at a
folder on your PC and any device on the same network — phone, tablet, laptop, smart TV
browser, or the companion Android / Google TV app — can browse and stream it. No cloud
accounts for viewers and no telemetry.

```
Client (public)                      Host (password-protected)
┌──────────────────────────┐         ┌──────────────────────────────┐
│ browse / search / filter │         │ pick media directory         │
│ thumbnails, breadcrumbs  │  HTTP   │ CPU · RAM · disk · FFmpeg    │
│ OTT video/audio player   │◀───────▶│ activity log · settings      │
└──────────────────────────┘         └──────────────────────────────┘
```

## Quick start

Requires Node.js **18.15+** (no other runtime deps beyond Express).

```bash
npm install
npm start
```

Run checks and unit tests:

```bash
npm run check
npm test
```

The console prints every LAN URL, for example `http://192.168.1.50:7010`.

1. Open **`/host`** on the host machine → create the host password (min 8 characters).
   From non-localhost addresses, provide the one-time setup token printed to the console.
2. Point it at your media folder (e.g. `D:\Media` or `/home/you/Videos`).
3. Share any printed URL with devices on the same Wi-Fi/LAN. Done.

Data lives in `data/`: `config.json` (port, media dir, host password hash; written atomically with `0600` permissions),
`log.jsonl` (activity log) and `cache/` (thumbnails, sprites, metadata, posters, HLS sessions), all git-ignored —
nothing sensitive is committed.

## What works — and what honestly doesn't (yet)

| Feature | Status |
|---|---|
| HTTP Range streaming (video/audio), images, docs, downloads | ✅ |
| MKV/AVI/TS remux and unsupported-codec video transcoding to HLS | ✅ with FFmpeg; requires a compatible browser |
| Multi-audio HLS track selection (`?audio=`) | ✅ with FFmpeg |
| Grid + list view, breadcrumbs, real-time search, type filters | ✅ |
| OTT player: ±10 s skip, speed, volume/mute, fullscreen, queue, repeat, PiP | ✅ |
| Seek-preview thumbnails on hover (sprite sheets, cached) | ✅ with FFmpeg |
| **Multiple subtitles** (extracted from MKV/etc. to WebVTT, cached) | ✅ with FFmpeg |
| External sibling `.srt`/`.vtt` subtitles | ✅ no FFmpeg needed |
| **Multiple audio tracks (native)** | ⚠️ browser-dependent¹ |
| Video thumbnails (lazy, background single-worker queue) | ✅ with FFmpeg |
| Online poster lookup (IMDb suggestion API, cached) | ✅ enabled by default |
| Play/download, subtitle & login activity logging | ✅ |
| Host panel: CPU/RAM/disk/uptime/FFmpeg status, LAN IPs, log tail | ✅ |

**¹ Audio tracks honesty:** browsers only expose `HTMLMediaElement.audioTracks`
where supported (Safari does; Chromium generally does not). FilesFlix detects this
and shows the menu only when switching can actually work. For HLS sessions, FilesFlix
supports explicit audio-stream switching via `/api/hls/prepare?audio=<index>`.

**Without FFmpeg:** browsing and browser-compatible direct playback still work, but
HLS conversion, video thumbnails, seek-previews, embedded-subtitle extraction
and audio-track metadata are unavailable. Install FFmpeg (`winget install Gyan.FFmpeg`,
`sudo apt install ffmpeg`) on `PATH`, or set `FFMPEG_PATH`/`FFPROBE_PATH` and **restart**
the server.

## Security & privacy posture

- **Client is public on the LAN by design** — that's the product. Only the host
  panel asks for a password (async scrypt-hashed, HttpOnly `SameSite=Strict` cookie,
  per-IP login rate limit, loopback-or-token first-run setup).
- **Path containment**: every file API addresses a *relative* path under the
  media root; absolute paths, `..`, and symlink escapes are refused. Pointing
  `mediaDir` at the `data/` directory is refused.
- **Active content safety**: `.html`, `.htm`, `.xhtml`, `.svg`, and `.xml` files
  in the media root are served with `Content-Security-Policy: sandbox; default-src 'none'`
  and `Content-Disposition: attachment` to prevent same-origin stored XSS.
- **Local-only logging & optional poster lookups**: activity logging is local-only
  (`data/log.jsonl`). When viewing a video detail sheet, `/api/poster` queries the
  public IMDb suggestion endpoint with the cleaned filename to fetch poster art and
  caches the result under `data/cache/posters/`. No analytics or telemetry are sent.

## Performance notes

- Streams are never fully buffered: `fs.createReadStream` range slices go
  straight to the socket with disconnect cleanup; client-side `<video>` buffering does the rest.
- Thumbnail generation: 1 worker, 200 ms gap between jobs, capped queue,
  content-addressed cache (`path+mtime+size`), boot-time eviction caps.
- CPU% is sampled on demand — no background polling.
- HLS transcoding uses CPU/GPU (with automatic `h264_nvenc` → `libx264` fallback)
  and disk while encoding. Completed sessions are reused; idle encoders stop after
  **30 seconds**. Session-count limits are not a disk-byte quota.
- Zero frameworks, zero blur/shader effects; animations are transform-only.

## API (all under `/api`)

| Route | Auth | Purpose |
|---|---|---|
| `GET /config` | — | whether a library exists |
| `GET /browse?dir=rel` | — | listing + breadcrumbs (+ queues thumbs) |
| `GET /search?q=` | — | bounded recursive search |
| `GET /stream?path=rel` | — | Range-request streaming (videos/audio/images/docs) |
| `GET /hls/prepare?path=rel&audio=n&start=s` | — | choose native playback or create/reuse an HLS session |
| `POST /hls/:key/stop` | — | stop an HLS session |
| `GET /hls/:key/master.m3u8` | — | growing or completed HLS playlist |
| `GET /hls/:key/seg/:name` | — | initialization and media fragments |
| `GET /download?path=rel` | — | attachment download |
| `GET /poster?name=filename` | — | IMDb poster metadata lookup (JSON, cached) |
| `GET /thumb?path=rel&mt=ms` | — | cached video thumbnail (404 until ready) |
| `GET /meta?path=rel` | — | duration, audio/subtitle streams (ffprobe) |
| `GET /sprite?path=rel` | — | seek-preview sprite sheet info |
| `GET /spriteImg?k=key` | — | seek-preview sprite sheet JPEG |
| `GET /subtitle?path=rel&idx=n&offset=s` / `?srt=rel&offset=s` | — | WebVTT subtitles |
| `GET /host/session` | — | session state (for the gate UI) |
| `POST /host/setup`, `/host/login`, `/host/logout` | — | password setup & sessions |
| `GET/PATCH /host/panel`, `/host/settings`, `/host/system`, `/host/roots`, `/host/logs` | host | admin panel |

## Project layout

```
server/            Express app, config, activity log, auth, system stats
  routes/          browse · stream · host APIs
  media/           FFmpeg detection, HLS engine, poster lookup, thumbs queue, ffprobe/sprite/subs, cache pruning
public/            client explorer + OTT player + host panel (plain HTML/CSS/JS)
android-client/    NextPlayer-based Android & Google TV companion app
docs/              web player, Android client, and compatibility docs
data/              runtime state: config.json, log.jsonl, cache/ (git-ignored)
```

## Roadmap ideas

- TV-style "Continue watching" rows (local-only, still no accounts)
- Playlist/shuffle for audio
- Optional LAN-scoped HTTPS / TLS configuration
