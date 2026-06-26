/* PiScope feed player — plays a camera the lowest-latency way the link allows.
 *
 * Three transports, tried best-first and falling back on failure:
 *   1. WebRTC  — only when viewing over Tailscale (a *.ts.net host) and the Pi
 *      has it enabled. UDP/RTP, so on a constrained cellular link it DROPS late
 *      frames and stays live instead of buffering a growing delay. The real fix
 *      for remote viewing.
 *   2. MSE     — H264 remuxed by go2rtc into fragmented MP4, played via Media
 *      Source. Native H264, no transcode, ~5-10x lighter than MJPEG. The LAN
 *      default and the fallback when WebRTC can't connect.
 *   3. MJPEG   — the always-works floor: native-MJPEG IP cameras, or browsers
 *      without MSE (older iOS Safari).
 *
 * createFeed() binds to a <video> (WebRTC/MSE) + <img> (MJPEG) sharing one
 * container, shows exactly one at a time, reports the live transport via onMode,
 * and returns a controller with .stop().
 */

// Camera types go2rtc delivers as H264 — mirror of H264_TYPES in server.py.
const H264_TYPES = new Set(['bambu_x1', 'bambu_p1', 'prusa_buddy', 'rtsp', 'custom']);

// Accessed over Tailscale? Only then is WebRTC's tailnet ICE candidate reachable
// and the per-camera "low quality remote" downscale relevant. On the LAN the MSE
// path is already optimal, so we leave it untouched.
const REMOTE = location.hostname.endsWith('.ts.net');
const RTC_OK = typeof RTCPeerConnection !== 'undefined';

// Pick the Media Source implementation. Desktop/Android expose MediaSource;
// iPhone Safari (iOS 17.1+) only exposes ManagedMediaSource — without this it
// would have no MSE and fall back to slow MJPEG. Prefer plain MediaSource when
// both exist (simpler attachment); use ManagedMediaSource otherwise.
const HAS_MS = typeof MediaSource !== 'undefined';
const MMS = (typeof self !== 'undefined' && self.ManagedMediaSource) || null;
const MS_IMPL = HAS_MS ? MediaSource : MMS;
const USE_MANAGED = !HAS_MS && !!MMS;

// Capability gate: any MSE-capable browser supports H264 High, so this single
// check tells us whether the fMP4 path is worth attempting at all.
const MSE_OK = !!MS_IMPL &&
  MS_IMPL.isTypeSupported('video/mp4; codecs="avc1.640029"');

const MAX_BUFFER = 30;   // seconds of media to retain before trimming
const TARGET_LAT = 2.5;  // seconds behind live we aim to sit (a jitter cushion)
const MAX_DRIFT = 12;    // seconds behind live before we give up and hard-seek

// MJPEG is the floor: when WebRTC and MSE both fail we drop to it. (The on-screen
// encode badge shows which transport is live, so the fallback is never silent.)
const ALLOW_MJPEG_FALLBACK = true;

function createFeed(video, img, cam, { onLive, onError, onMode, webrtc } = {}) {
  let stopped = false, usingImg = false;
  let ms = null, sb = null, reader = null, abort = null, trimTimer = null, objUrl = null;
  let playWatch = null, reconnectTimer = null, started = false;
  let rtc = null, rtcWatch = null;
  const queue = [];

  // Remote (cellular) viewers of a "low quality" camera get the downscaled
  // ~480p stream so the relayed tailnet path can carry it; everyone else gets
  // full resolution. MJPEG fallback always uses the full-res source name.
  const lo = REMOTE && cam.remote_quality === 'low' && H264_TYPES.has(cam.type);
  const streamId = lo ? `${cam.id}_lo` : cam.id;

  function emitLive() { if (!stopped && onLive) onLive(); }
  function emitError() { if (!stopped && onError) onError(); }
  function emitMode(base) { if (!stopped && onMode) onMode(lo ? `${base} 480p` : base); }
  function onPlaying() { started = true; emitMode('H264'); emitLive(); }

  // ---- MJPEG fallback (the original, always-works path) --------------------
  function useImg() {
    if (usingImg) return;   // already on MJPEG — don't reconnect on a repeat fallback
    usingImg = true;
    video.classList.add('hidden');
    try { video.srcObject = null; } catch (_) {}
    video.removeAttribute('src');
    img.onload = emitLive;
    img.onerror = emitError;
    img.classList.remove('hidden');
    emitMode('MJPEG');
    img.src = `/proxy/stream.mjpeg?src=${encodeURIComponent(cam.id)}&_=${Date.now()}`;
  }

  function fallback() {
    if (stopped) return;
    cleanupMse();
    if (ALLOW_MJPEG_FALLBACK) { useImg(); return; }
    // Fallback disabled: stay on H264 — briefly wait, then reconnect the MSE
    // stream so we never silently swap to MJPEG mid-troubleshoot.
    reconnectTimer = setTimeout(() => { if (!stopped) useMse(); }, 800);
  }

  // ---- WebRTC path (remote / Tailscale only) -------------------------------
  // UDP/RTP transport via go2rtc. Late frames are dropped, not buffered, so a
  // weak cellular link stays live (lower fps) instead of falling seconds behind.
  async function useWebRTC() {
    let pc;
    try {
      pc = new RTCPeerConnection({ iceServers: [], bundlePolicy: 'max-bundle' });
    } catch (_) { return rtcFallback(); }
    rtc = pc;
    started = false;
    pc.addTransceiver('video', { direction: 'recvonly' });

    pc.ontrack = (e) => {
      if (stopped || !e.streams || !e.streams[0]) return;
      img.classList.add('hidden'); img.removeAttribute('src');
      video.muted = true; video.autoplay = true; video.playsInline = true;
      try { video.srcObject = e.streams[0]; } catch (_) { return rtcFallback(); }
      video.classList.remove('hidden');
      video.play().catch(() => {});
    };
    pc.addEventListener('connectionstatechange', () => {
      if (stopped || pc !== rtc) return;
      const s = pc.connectionState;
      if (s === 'connected') { started = true; emitMode('WEBRTC'); emitLive(); }
      else if (s === 'failed' || s === 'closed') rtcFallback();
    });

    try {
      await pc.setLocalDescription(await pc.createOffer({ offerToReceiveVideo: true }));
      await waitIce(pc);
      if (stopped) return;
      const resp = await fetch(`/proxy/webrtc?src=${encodeURIComponent(streamId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/sdp' },
        body: pc.localDescription.sdp,
      });
      if (!resp.ok) return rtcFallback();
      let answer = (await resp.text()).trim();
      // go2rtc returns the answer as raw SDP; tolerate a JSON {type,sdp} too.
      if (answer.startsWith('{')) { try { answer = (JSON.parse(answer).sdp || '').trim(); } catch (_) {} }
      if (stopped || !answer.startsWith('v=')) return rtcFallback();
      await pc.setRemoteDescription({ type: 'answer', sdp: answer });
    } catch (_) { return rtcFallback(); }

    // If it hasn't connected shortly after signaling, the tailnet candidate is
    // unreachable (e.g. UDP+TCP both blocked) — drop to MSE/MJPEG.
    rtcWatch = setTimeout(() => { if (!stopped && !started) rtcFallback(); }, 8000);
  }

  // Resolve once ICE gathering completes. No STUN servers, so only quick host
  // candidates are gathered; cap the wait so a stuck gather can't hang us.
  function waitIce(pc) {
    if (pc.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise((res) => {
      let done = false;
      const finish = () => { if (done) return; done = true; pc.removeEventListener('icegatheringstatechange', chk); res(); };
      const chk = () => { if (pc.iceGatheringState === 'complete') finish(); };
      pc.addEventListener('icegatheringstatechange', chk);
      setTimeout(finish, 1500);
    });
  }

  function cleanupRtc() {
    if (rtcWatch) { clearTimeout(rtcWatch); rtcWatch = null; }
    if (rtc) { try { rtc.close(); } catch (_) {} rtc = null; }
  }

  function rtcFallback() {
    if (stopped) return;
    cleanupRtc();
    if (MSE_OK && H264_TYPES.has(cam.type)) useMse();
    else useImg();
  }

  // ---- MSE / fragmented-MP4 path -------------------------------------------
  async function useMse() {
    started = false;
    abort = new AbortController();
    let resp;
    try {
      resp = await fetch(
        `/proxy/stream.mp4?src=${encodeURIComponent(streamId)}&_=${Date.now()}`,
        { signal: abort.signal, cache: 'no-store' }
      );
    } catch (_) { return fallback(); }
    if (stopped) { cancelBody(resp); return; }

    const mime = resp.headers.get('Content-Type') || '';
    if (!resp.ok || !mime.startsWith('video/mp4') || !MS_IMPL.isTypeSupported(mime)) {
      cancelBody(resp);
      return fallback();
    }

    img.classList.add('hidden');
    img.removeAttribute('src');
    video.muted = true;
    video.autoplay = true;
    video.playsInline = true;
    video.classList.remove('hidden');

    ms = new MS_IMPL();
    if (USE_MANAGED) {
      // ManagedMediaSource (iPhone): attaches via srcObject and refuses to work
      // while remote playback (AirPlay) is enabled.
      try { video.disableRemotePlayback = true; } catch (_) {}
      try { video.srcObject = ms; } catch (_) { objUrl = video.src = URL.createObjectURL(ms); }
    } else {
      objUrl = video.src = URL.createObjectURL(ms);
    }
    video.addEventListener('error', fallback, { once: true });
    video.removeEventListener('playing', onPlaying);
    video.addEventListener('playing', onPlaying);
    // autoplay+muted usually starts on its own; nudge it once data is decodable.
    video.addEventListener('canplay', () => { video.play().catch(() => {}); }, { once: true });
    video.addEventListener('loadeddata', () => { video.play().catch(() => {}); }, { once: true });

    // Watchdog: some browsers (notably iPhone ManagedMediaSource) can accept the
    // stream yet never paint a frame, with no 'error' to catch — a silent black
    // screen. If playback hasn't actually advanced shortly after data arrives,
    // bail to the always-works MJPEG path so the user never gets a blank feed.
    playWatch = setTimeout(() => {
      if (!stopped && !started && (video.readyState < 3 || video.currentTime === 0)) fallback();
    }, 6000);

    ms.addEventListener('sourceopen', () => {
      if (objUrl) { URL.revokeObjectURL(objUrl); objUrl = null; }
      if (stopped) return;
      try {
        sb = ms.addSourceBuffer(mime);
        sb.mode = 'segments';
      } catch (_) { return fallback(); }
      sb.addEventListener('updateend', pump);
      sb.addEventListener('error', fallback);
      reader = resp.body.getReader();
      trimTimer = setInterval(trim, 2000);
      readLoop();
    }, { once: true });
  }

  async function readLoop() {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (stopped) return;
        if (done) return fallback();   // upstream ended — reconnect via fallback
        if (value && value.byteLength) { queue.push(value); pump(); }
      }
    } catch (_) { fallback(); }
  }

  function pump() {
    if (stopped || !sb || sb.updating || !queue.length) return;
    const chunk = queue.shift();
    try {
      sb.appendBuffer(chunk);
    } catch (e) {
      if (e && e.name === 'QuotaExceededError') {
        queue.unshift(chunk);   // out of room — trim() will free space, retry next tick
        trim(true);
      } else {
        fallback();
      }
    }
  }

  // Drop old buffered media (bounded memory + latency) and snap to the live edge
  // if we've drifted behind. Runs on its own timer so it never races appendBuffer.
  function trim(force) {
    if (stopped || !sb || sb.updating || !sb.buffered.length) return;
    const start = sb.buffered.start(0);
    const end = sb.buffered.end(sb.buffered.length - 1);
    if (force || end - start > MAX_BUFFER) {
      const to = Math.max(start + 1, (video.currentTime || end) - 8);
      if (to > start) { try { sb.remove(start, to); } catch (_) {} return; }
    }
    // Keep latency bounded without the stutter a seek causes. A seek lands on a
    // non-keyframe and stalls until the next keyframe arrives — which is exactly
    // the "good for a few seconds then choppy" symptom. Instead, nudge playback
    // a touch faster when we fall behind so we drift back to live smoothly, and
    // only hard-seek if we've fallen hopelessly behind (a long stall).
    if (video.readyState > 1) {
      const drift = end - video.currentTime;
      if (drift > MAX_DRIFT) {
        // Hopelessly behind (a long stall) — jump forward, but land on the
        // cushion, not the bleeding edge, so we don't immediately re-starve.
        try { video.currentTime = end - TARGET_LAT; } catch (_) {}
        video.playbackRate = 1.0;
      } else if (drift > TARGET_LAT + 2) {
        video.playbackRate = 1.05;   // a bit behind target — ease back gently
      } else if (drift < 1.0) {
        video.playbackRate = 0.97;   // too close to the edge — protect the cushion
      } else {
        video.playbackRate = 1.0;
      }
    }
  }

  function cancelBody(resp) { try { resp.body.cancel(); } catch (_) {} }

  function cleanupMse() {
    if (trimTimer) { clearInterval(trimTimer); trimTimer = null; }
    if (playWatch) { clearTimeout(playWatch); playWatch = null; }
    try { video.playbackRate = 1.0; } catch (_) {}
    try { if (abort) abort.abort(); } catch (_) {}
    try { if (reader) reader.cancel(); } catch (_) {}
    try { if (ms && ms.readyState === 'open') ms.endOfStream(); } catch (_) {}
    if (objUrl) { try { URL.revokeObjectURL(objUrl); } catch (_) {} objUrl = null; }
    sb = null; ms = null; reader = null; abort = null; queue.length = 0;
  }

  // ---- start ---------------------------------------------------------------
  if (webrtc && RTC_OK && REMOTE && H264_TYPES.has(cam.type)) useWebRTC();
  else if (MSE_OK && H264_TYPES.has(cam.type)) useMse();
  else useImg();

  return {
    stop() {
      stopped = true;
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      cleanupRtc();
      cleanupMse();
      video.removeEventListener('playing', onPlaying);
      img.onload = img.onerror = null;
      img.removeAttribute('src');
      img.classList.add('hidden');
      try { video.srcObject = null; } catch (_) {}
      video.removeAttribute('src');
      try { video.load(); } catch (_) {}
    },
  };
}
