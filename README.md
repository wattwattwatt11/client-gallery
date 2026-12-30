# Client Photo Gallery

A self-hosted client gallery for photographers, built as a lightweight alternative to Pixieset. Share one link, and your client can view, pick favourites for retouching, and download their photos.

[中文说明 → README.zh-CN.md](README.zh-CN.md)

> **Note:** the interface is available in English and Simplified Chinese. The admin opens in Chinese by default; click **English** on the sign-in page to switch.

## Features

**For your clients (`/g/<id>` share link)**
- Full-screen cover, with justified, masonry or square grid layouts
- Optional password per gallery
- Tap ♡ to pick photos for retouching, with an optional pick limit and per-photo notes. Submitting the selection locks it.
- Clients can also mark photos as maybe or no and compare 2 or 4 side by side. Every submission is kept as a separate round, and changes after submitting need the photographer to unlock.
- Replacing a photo keeps the old version. Retouched photos are matched to their originals by filename, with manual correction.
- The admin home page lists what needs attention. Deleted galleries stay in the trash for 30 days.
- Branding: logo, three themes, accent colour, fonts and contact links. Each client gallery can be in English or Simplified Chinese, and the admin can switch between both.
- Search photos across all galleries by filename, folder or client note.
- Photos grouped into folders (e.g. ceremony / outdoor / dinner), and folders can be hidden
- Download a single original, or a ZIP of everything, the retouched set or the picks. Originals are served untouched.
- On retouched photos, tap ✎ “needs adjustment” and describe the change, then submit. Re-uploading the same filename marks it “updated” for the client.

**For you (`/admin`)**
- Drag-and-drop upload. A file with the same name replaces the old one. Thumbnails and web-size copies are generated automatically.
- Videos (MP4 / MOV, such as a wedding SDE) get their own tab. Uploads are chunked and resume after a dropped connection. A 1080p web version is made for playback, and clients download the original.
- Animated GIFs play inside the gallery and are left out of proofing.
- See which photos the client picked, with their notes
- Revision requests on retouched photos: see each note, copy the filenames for Lightroom, start a new round
- Copy all picked filenames in one click, then paste them into Lightroom's Library Filter (Text → Filename → Contains) to select every pick at once
- Cover focal point, cover style, grid layout and spacing are adjustable per gallery, with a live desktop and phone preview of the real client page
- Sort by capture time (EXIF DateTimeOriginal, including sub-seconds), by filename, or by manual drag-and-drop
- Visit statistics: daily visits and unique visitors, most-viewed photos, downloads, mobile vs desktop. Your own admin visits are excluded, and no IP addresses are stored.
- **Access control**: per-gallery client and family links, expiry, instant revoke, hashed gallery passwords with rate limiting (an encrypted copy lets the photographer look one up later), separate download switches for originals and retouched photos
- **Download jobs**: server-side ZIPs with progress, resumable parts and accurate delivery stats
- **Multiple photographers**: optional public sign-up with email confirmation, isolated accounts, storage limits, a landing page and an owner-only platform page. Sign-up is off by default.
- **Notifications** (in-app and email) and an activity log per gallery

## Tech stack

- Node.js 24, Express 5
- SQLite through the built-in `node:sqlite` module (no external database)
- [sharp](https://sharp.pixelplumbing.com/) for resizing and EXIF
- [archiver](https://github.com/archiverjs/node-archiver) for ZIP downloads (store mode, no recompression)
- [SortableJS](https://sortablejs.github.io/Sortable/) for drag-and-drop ordering
- Plain HTML/CSS/JS front end, no build step

## Quick start

Requires **Node.js 22.13 or later** (24 recommended).

```bash
npm install
ADMIN_PASSWORD=change-me npm start
```

Open http://localhost:3000/admin.

Alternatively, create a `.env` file next to `server.js`:

```bash
ADMIN_PASSWORD='change-me'
PORT=3000
```

## Configuration

| Variable | Purpose |
|---|---|
| `ADMIN_PASSWORD` | Admin login password (required) |
| `PORT` | HTTP port, default `3000` |
| `DATA_DIR` | Where photos and the database live, default `./data` |
| `SESSION_SECRET` | Cookie signing key. If unset, one is generated and stored in `DATA_DIR/secret`. |
| `DOWNLOAD_PART_MB` | ZIP downloads are split into parts of this size, default `500` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Optional. Outgoing mail for notifications (port 465 = TLS, 587 = STARTTLS). Set recipients under **通知设置** in the admin. |
| `SITE_URL` | Optional. Public address used in emails, e.g. `https://photos.example.com`. Otherwise it is taken from the address the owner uses when saving settings. |
| `DISK_RESERVE_GB` | Uploads from other photographers stop when free disk space would fall below this, default `10` |
| `VIDEO_MAX_GB` | Largest single video, default `10` |

Video uploads need `ffmpeg` on the server (`apt install ffmpeg` or `brew install ffmpeg`). Without it, everything else still works.

Cloudflare’s terms restrict serving video through its CDN on non-Enterprise plans unless you use its paid services. If you host many videos, serve them from an unproxied hostname, or use Stream or R2.

### Opening sign-up to other photographers

1. Configure SMTP (above) and restart.
2. Sign in as the owner: leave the email empty and use `ADMIN_PASSWORD`.
3. Under **Platform**, set a contact email and open sign-up. The landing page at `/` becomes public at the same time.

The bundled terms and privacy pages are starting drafts in `lib/site.js`. Review them for your own situation and country before opening sign-up.

All photos and the SQLite database are stored in `DATA_DIR`. **Back up that folder and you have backed up everything.**

## Deploying

### Docker

```bash
docker build -t gallery .
docker run -d --name gallery --restart always -p 3000:3000 \
  -e ADMIN_PASSWORD=change-me -v /srv/gallery:/data gallery
```

Put it behind any HTTPS reverse proxy (Caddy, nginx). Allow large request bodies for uploads, e.g. `request_body { max_size 300MB }` in Caddy.

### Cloudflare Tunnel (no open ports)

The author's own instance runs on an Oracle Cloud Always Free ARM VM (2 OCPU / 12 GB) behind a Cloudflare Tunnel, managed by systemd. With a tunnel, the server needs no public ports and HTTPS is handled by Cloudflare.

```bash
cloudflared tunnel --url http://localhost:3000
```

See the Cloudflare docs to bind your own domain.

## Tests

```bash
npm test
```

## Contributing

Issues and pull requests are welcome. Things that would help most:

- English (or other) translations of the interface
- Bug reports from real client deliveries

By submitting a pull request, you agree that your contribution is licensed under the same license as this project (AGPL-3.0).

## License

[GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only). The sample photos in `public/samples` are CC0 photos from StockSnap and Wikimedia Commons ([credits](public/samples/CREDITS.txt)).

You may use, modify and self-host this software freely. If you run a **modified** version as a service for other people, you must make your modified source code available to those users under the same license.
