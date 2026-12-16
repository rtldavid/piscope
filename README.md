# PiScope

A small camera-feed appliance for Raspberry Pi. It pulls in feeds from IP
cameras, RTSP streams, and Bambu Lab / Prusa printers, and serves a single
full-screen console where you flip between feeds with two arrows (or the
← / → keys). It can overlay live **print stats** (a progress ring + time left)
on each feed, installs on your phone as an app, and — with Tailscale — is
reachable from anywhere.

It lives at **your Pi's IP and a port** — e.g. `http://192.168.1.10:8080/`.
Nothing fancy with the network.

```
 Pi (192.168.1.10)
  └─ docker
       ├─ piscope-web      ──► published on port 8080   ← browse here
       │     (nginx front door: video straight from go2rtc, pages/API from the app)
       ├─ piscope-app      ──► internal only
       │     (UI, JSON API, printer stats, camera config)
       └─ piscope-go2rtc   ──► internal only (hidden)
             (the feed engine)

   cameras / printers ──► go2rtc ──► nginx ──► your browser
                                        ▲
                             app (auth check, pages, API)
```

Only nginx's port is published. The **go2rtc** feed engine — which does the
hard RTSP/Bambu work and the one-connection fan-out — and the Python app stay
on an internal Docker network. nginx hands the video bytes straight from go2rtc
to your browser (no Python in the hot path) and asks the app whether the viewer
is signed in first, so the console password still gates every stream. You get
one clean `pi-ip:port`, nothing else to expose.

---

## Requirements

- Raspberry Pi (64-bit Raspberry Pi OS recommended).
- Docker + the compose plugin:
  ```bash
  curl -fsSL https://get.docker.com | sh
  sudo usermod -aG docker $USER   # then log out/in
  ```

---

## Setup

1. **Copy the project to your Pi**, then from inside it:
   ```bash
   docker compose up -d --build
   ```
   That's it. To use a different port:
   ```bash
   PORT=8000 docker compose up -d --build
   ```

2. **Open the console** from any device on your network:
   ```
   http://<your-pi-ip>:8080/
   ```
   Find the Pi's IP with `hostname -I` if you don't know it.

3. **Add cameras** at `http://<your-pi-ip>:8080/admin`.

---

## Adding cameras

Open **⚙ Manage**. Pick the source type:

| Type | What to enter |
|------|----------------|
| **IP camera** | An HTTP MJPEG or snapshot URL the camera exposes |
| **RTSP / RTSPS** | Full URL, creds inline: `rtsp://user:pass@ip:554/stream1` |
| **Bambu X1 / X1C / X1E** | Printer IP + LAN access code |
| **Bambu P1 / P1S / P2S / A1** | Printer IP + LAN access code (see note below) |
| **Prusa Buddy Cam** | The Buddy cam's IP — Core One / XL / MK4 / MINI |
| **Custom** | Any raw go2rtc source string |

### Bambu Lab setup (important)

1. On the printer: enable **LAN Mode** and **LAN Liveview**. The 8-digit
   **access code** is shown on that screen.
2. On newer "authorization control" firmware this lives under **Developer
   Mode**, which you must turn on manually — it keeps the video stream open.
3. The liveview toggle can occasionally get disabled by a firmware update; if a
   feed won't connect, re-enable it and **restart the printer**.

**X1 series** stream over RTSPS on port 322 and work directly. **P1/A1 series**
vary by firmware — PiScope tries the same endpoint first, but if it never
connects, that model doesn't expose RTSPS directly. In that case run the
[bambu-go2rtc](https://github.com/synman/bambu-go2rtc) helper alongside and add
the camera as a **Custom** source pointing at it. One real constraint to
remember: a Bambu printer only allows **one** camera connection at a time —
routing everything through PiScope (which holds one upstream and fans it out) is
what keeps it from fighting with Bambu Handy / Studio.

### Prusa Buddy Cam setup

The Prusa on-board camera (Core One, XL, MK4, MINI on Buddy firmware) streams
H264 over RTSP. In the **Prusa mobile app**, open the printer's camera, tap the
**gear icon**, and turn on **RTSP stream on local network**. Then add a
**Prusa Buddy Cam** with the **camera's IP** — note it's a separate IP from the
printer/PrusaLink. PiScope streams it from `rtsp://<ip>/live`.

---

## Print stats overlay

PiScope can overlay live print progress on a feed — a blue progress ring with
percentage, an estimated time-left countdown, and the current bed temperature.
It's **read-only** (no printer control) and only shows while a print is running.

Enable it per camera in **⚙ Manage → Print stats**: pick a source, enter the
**printer's** address/credentials, and toggle the ring / time-left / bed-temp
overlays.

| Source | Reads from | Needs |
|--------|-----------|-------|
| **Prusa (PrusaLink)** | `GET /api/v1/status` | Printer IP + PrusaLink API key |
| **Bambu (LAN)** | MQTT over TLS (:8883) | Printer IP + access code; serial auto-discovered |
| **Klipper (Moonraker)** | `/printer/objects/query` | Moonraker host (`:7125`), optional API key |

> The Prusa / Klipper **printer** usually has a different IP than its camera —
> enter the printer's IP in Print stats, not the camera's.

---

## Display options

**⚙ Manage → 🖥 Display** controls how feeds appear on the console:

- **Auto-advance** — rotate through feeds one at a time, on an adjustable
  **5–60 s** interval. Using the ← / → arrows or tapping a dot restarts the
  countdown so it doesn't jump straight away.
- **Grid view** — tile every feed on one screen at once. Each tile shows its
  print progress as a **bar along the bottom** and the **time remaining in the
  top-right** corner. (Auto-advance is ignored while grid view is on.)

These are global console settings (saved in `./data/display.json`) and apply to
every device viewing PiScope.

---

## Security

**⚙ Manage → 🔒 Security** can password-protect the whole console — the viewer,
the Manage page, every stream, and the API. On a fresh install PiScope asks
once, before anything is set up, whether you want a password. You can enable,
change, or turn it off any time from the Security tab.

- The password is stored as a **salted scrypt hash** in `./data/auth.json` —
  never in cleartext. Logging in sets a signed session cookie (30 days);
  changing or disabling the password signs every device out.
- Printer credentials (PrusaLink API keys, Bambu access codes, and passwords
  embedded in RTSP URLs) are **encrypted at rest** in `./data/cameras.json`
  with a key generated on first boot (`./data/.secret_key`), and are **never
  sent back to the browser** — the API returns them redacted. When editing a
  camera, leave a credential blank to keep the saved one.
- Without a password, anyone on your LAN can view feeds and change settings —
  that's the trade-off the first-run prompt is about. If you ever expose
  PiScope beyond Tailscale Serve, set a password first.

---

## Instant switching (keep-warm)

H264 feeds (Bambu, Prusa, RTSP, and re-encoded IP cameras) take a few seconds to
appear because go2rtc spins up a transcode on demand. To make a feed switch **instantly**, toggle **WARM** on
it in **⚙ Manage**. That holds its transcode running continuously — instant, but
it costs roughly a quarter to a full CPU core per warm feed, so enable it only
for the feeds you flip to most.

---

## How feeds are streamed

PiScope picks the best transport the link allows, best-first, and falls back
automatically — the small **encode badge** under the dots shows which one is live
(`WEBRTC` / `H264` / `MJPEG`). You can hide that badge per camera in **⚙ Manage →
Feeds**.

1. **WebRTC** — used when you're viewing **over Tailscale** and the Pi has it
   enabled. UDP/RTP, so on a weak cellular link it **drops late frames and stays
   live** instead of buffering a growing delay (the way Wyze-class apps behave).
   This is the real fix for remote viewing. It connects **device-to-device over
   the tailnet only** — go2rtc advertises just the Pi's Tailscale IP as the ICE
   candidate (no STUN, nothing public). See "WebRTC over Tailscale" below.
2. **MSE / H264** — H264 feeds (Bambu, Prusa, RTSP, custom) play as **fragmented
   MP4 through the browser's Media Source player**: go2rtc *remuxes* the camera's
   native H264 (no transcode), ~**5–10× less data than MJPEG**. This is the LAN
   default and the fallback when WebRTC can't connect. (iPhone Safari is
   supported via `ManagedMediaSource`.)
3. **MJPEG** — the always-works floor: native-MJPEG IP cameras, or browsers
   without Media Source.

### Heavy MJPEG cameras (re-encode to H264)

Some IP cameras push a very fat MJPEG stream — a 1080p feed at ~16 fps can be
**200+ Mbit/s**, which stalls a browser tab or a Wi-Fi link and shows up as
**NO SIGNAL** even though the camera is fine. For those, set **Streaming →
Re-encode this MJPEG camera to H264** on the camera in **⚙ Manage → Feeds**
(native resolution, or downscaled to 720p for a lighter encode). PiScope then
runs an ffmpeg transcode on the Pi and the feed plays through the smooth H264
path like a Bambu or Prusa camera, at roughly 3–4 Mbit/s. It costs about one CPU
core while someone is watching (or while **WARM** is on). If the camera already
plays fine, leave it off — and if you can lower the JPEG quality or frame rate
in the camera's own settings, that's cheaper still.

### Remote quality (per camera)

Over Tailscale on cellular, traffic is often **relayed** (Tailscale DERP) rather
than peer-to-peer, which caps throughput. For heavy feeds you can set **Remote
streaming → Downscale to ~480p** per camera in **⚙ Manage → Feeds**. PiScope then
serves a smaller re-encoded stream **to remote viewers only** (LAN stays full
resolution). It costs Pi CPU **only while a remote viewer is watching it**.

### WebRTC over Tailscale

WebRTC needs go2rtc's media port reachable by the browser. PiScope keeps this
private: `start.sh` detects the Pi's Tailscale IP and binds go2rtc's `8555`
(UDP + TCP) **to that tailnet address only**, and go2rtc advertises it as the
sole ICE candidate. go2rtc's API/RTSP ports stay internal as before — only the
tailnet-bound media port is published, and only the app's port faces the LAN.

It turns on by itself once Tailscale is up: after running the remote-access
setup, **restart PiScope** (`sudo systemctl restart piscope`) so it can detect
the tailnet IP. Set `WEBRTC_ENABLED=false` to force it off.

---

## Remote access from your phone (PWA + Tailscale)

PiScope is an installable **PWA** and can be reached from anywhere over
**Tailscale** — a private mesh VPN, with no ports forwarded and nothing exposed
to the public internet.

> There's a built-in guide at **⚙ Manage → 📱 Remote Access** that walks through
> all of this with copy-paste commands and a QR code to open the app on your
> phone. The steps below are the same thing in text.

**1. Expose PiScope on your tailnet (run on the Pi):**

```bash
./tailscale-setup.sh
```

This installs Tailscale (if needed), runs `tailscale up` (follow the login
link), and `tailscale serve` to publish the app over HTTPS at
`https://<pi-host>.<your-tailnet>.ts.net/`.

One-time, in the [Tailscale admin console](https://login.tailscale.com/admin):
turn on **MagicDNS** and **HTTPS certificates** (both free) — `tailscale serve`
needs them to issue the certificate.

**2. On your phone:**

- Install the **Tailscale app** and sign into the **same** tailnet.
- Open the `https://….ts.net/` URL.
- Use **Add to Home Screen** (iOS) / **Install app** (Android). PiScope opens
  full-screen like a native app and the shell loads instantly — even offline
  (the live video itself still needs the connection).

The HTTPS origin is what makes it fully installable: a service worker (offline
shell + install prompt) only runs in a secure context, so a plain
`http://<tailscale-ip>:8080` won't install on Android.

> Access is limited to devices on your tailnet, and there's no app-level login —
> so keep it on **Serve** (tailnet-private), not Funnel (public). If you do want
> a login anyway, enable one under **⚙ Manage → 🔒 Security**.

---

## Managing

```bash
docker compose logs -f          # watch logs
docker compose restart          # restart
docker compose down             # stop
docker compose up -d --build    # apply code changes
```

Your camera list persists in `./data/cameras.json`. On boot the app re-pushes
every camera into go2rtc, so a reboot just works.
