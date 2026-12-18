<div align="center">

# PiScope

**View different 3D printer video streams in one place.**
And stats if you want. Runs on a praspbery pi on your local network. Optional remote access setup through tailscale.

<div align="center">

<img src="assets/pi1.png" width="480">

---
<div align="center">

**3 modes: Slideshow, Manual, Grid**

<div align="center">

<img src="assets/pi2.png" width="480">

- **Device Specific Modes:** You can assign different modes for different devices you use to connect.
- **Stream Types supported:**

<img src="assets/pi3.png" width="308">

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
| **Bambu P1 / P1S / A1** | Printer IP + LAN access code (see note below) |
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

---

## Low-latency mode (optional)

The default uses MJPEG, which is solid through the reverse proxy (~1s latency).
For lower latency you can switch to **WebRTC**, but WebRTC media needs go2rtc
reachable from the browser, so you'd publish its ports too:

1. In `docker-compose.yml`, add to the `go2rtc` service:
   ```yaml
   ports:
     - "1984:1984"
     - "8555:8555/udp"
   ```
2. Set `WEBRTC_ENABLED=true` on the `app` service.

For most "watch my printers and cameras" uses, MJPEG is fine.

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
