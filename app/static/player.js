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
const PREBUFFER = 2.5;   // seconds to buffer BEFORE starting playback (the cushion)
const TARGET_LAT = 2.5;  // seconds behind live we aim to sit after a recovery seek
const MAX_DRIFT = 8;     // seconds behind live before we snap forward to live
const STALL_MS = 1200;   // frozen this long WITH data buffered ahead => seek to live
const HARD_STALL_MS = 3500;  // frozen this long with NO data ahead => reconnect the stream
const RECONNECT_MIN_MS = 2500;  // floor between reconnects so recovery can't busy-loop

// MJPEG is the floor: when WebRTC and MSE both fail we drop to it. (The on-screen
// encode badge shows which transport is live, so the fallback is never silent.)
const ALLOW_MJPEG_FALLBACK = true;

function createFeed(video, img, cam, { onLive, onError, onMode, onWait, webrtc } = {}) {
  let stopped = false, usingImg = false;
  let ms = null, sb = null, reader = null, abort = null, trimTimer = null, objUrl = null;
  let playWatch = null, reconnectTimer = null, started = false, imgWatch = null;
  let rtc = null, rtcWatch = null;
  let lastT = 0, lastAdvanceAt = 0, lastSeekAt = 0;   // stall detector: playhead pos + when it last moved + last recovery seek
  let startedPlay = false, lastReconnectAt = 0;       // prebuffer gate + reconnect throttle
  const queue = [];

  // Remote (cellular) viewers of a "low quality" camera get the downscaled
  // ~480p stream so the relayed tailnet path can carry it; everyone else gets
  // full resolution. MJPEG fallback always uses the full-res source name.
  const lo = REMOTE && cam.remote_quality === 'low' && H264_TYPES.has(cam.type);
  const streamId = lo ? `${cam.id}_lo` : cam.id;

  function emitLive() { if (!stopped && onLive) onLive(); }
  function emitError() { if (!stopped && onError) onError(); }
  // Fired whenever we (re)start connecting and no frame is showing yet, so the
  // UI can spin a loading indicator until emitLive/emitError resolves it.
  function emitWait() { if (!stopped && onWait) onWait(); }
  function emitMode(base) { if (!stopped && onMode) onMode(lo ? `${base} 480p` : base); }
  function onPlaying() {
    started = true;
    lastT = video.currentTime; lastAdvanceAt = performance.now(); lastSeekAt = 0;
    emitMode('H264'); emitLive();
  }

  // ---- MJPEG fallback (the original, always-works path) --------------------
  function useImg() {
    if (usingImg) return;   // already on MJPEG — don't reconnect on a repeat fallback
    usingImg = true;
    video.classList.add('hidden');
    try { video.srcObject = null; } catch (_) {}
    video.removeAttribute('src');
    let painted = false;
    // Watchdog: MJPEG has no 'error' event for a source that connects and streams
    // bytes but never delivers a frame the <img> can decode (e.g. a firehose the
    // tab can't keep up with, or malformed frames). Without this the spinner rides
    // forever AND the heavy stream keeps pegging the tab. If nothing paints in
    // time, cut the stream and report NO SIGNAL — mirrors playWatch on the MSE path.
    if (imgWatch) clearTimeout(imgWatch);
    imgWatch = setTimeout(() => {
      if (stopped || painted) return;
      img.onload = img.onerror = null;
      img.removeAttribute('src');   // stop pulling so it stops hammering the tab
      emitError();
    }, 10000);
    img.onload = () => {
      painted = true;
      if (imgWatch) { clearTimeout(imgWatch); imgWatch = null; }
      emitLive();
    };
    img.onerror = () => {
      if (imgWatch) { clearTimeout(imgWatch); imgWatch = null; }
      emitError();
    };
    img.classList.remove('hidden');
    emitMode('MJPEG');
    img.src = `/proxy/stream.mjpeg?src=${encodeURIComponent(cam.id)}&_=${Date.now()}`;
  }

  function fallback() {
    if (stopped) return;
    emitWait();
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
    video.classList.remove('hidden');   // reserve the feed slot while signaling (see useMse)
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
    // Show the (black) video element before the stream request, not after it
    // resolves — a cold on-demand stream can take seconds, and portrait layouts
    // size the rows below the feed off this element, so a hidden feed makes
    // them jump. Black-on-black, invisible on every other layout.
    img.classList.add('hidden');
    img.removeAttribute('src');
    video.classList.remove('hidden');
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

    startedPlay = false;
    video.muted = true;
    video.autoplay = false;   // we start playback ourselves once a cushion exists
    video.playsInline = true;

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
    // Playback is started by maybeStart() once PREBUFFER seconds are buffered, so
    // we sit a real cushion behind the live edge instead of riding it. iOS's
    // ManagedMediaSource ends a starved live source instantly; a cushion is what
    // keeps it alive across normal network jitter.

    // Watchdog: some browsers (notably iPhone ManagedMediaSource) can accept the
    // stream yet never paint a frame, with no 'error' to catch — a silent black
    // screen. Allow time to prebuffer + start before bailing to MJPEG.
    playWatch = setTimeout(() => {
      if (!stopped && !started && (video.readyState < 3 || video.currentTime === 0)) fallback();
    }, 10000);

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
      trimTimer = setInterval(trim, 1000);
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
    if (stopped || !sb || sb.updating || !queue.length) { maybeStart(); return; }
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
    maybeStart();
  }

  // Hold playback until PREBUFFER seconds are buffered, then start from the
  // oldest buffered frame so we play a cushion behind the live edge.
  function maybeStart() {
    if (stopped || startedPlay || !sb) return;
    let len, start, end;
    try {
      len = sb.buffered.length;
      if (!len) return;
      start = sb.buffered.start(0);
      end = sb.buffered.end(len - 1);
    } catch (_) { return; }
    if (end - start >= PREBUFFER) {
      startedPlay = true;
      try { if (video.currentTime < start) video.currentTime = start; } catch (_) {}
      video.play().catch(() => {});
    }
  }

  // Runs every second. Two jobs: keep the playhead alive (stall recovery) and
  // bound memory. The recovery half MUST run even while sb.updating is true —
  // the iOS wedge we recover from leaves appendBuffer stuck (updating === true
  // forever), so gating the whole function on !sb.updating (the old bug) meant
  // we bailed before ever recovering. Reading currentTime / buffered ranges is
  // safe mid-update; only sb.remove() needs an idle buffer.
  function trim(force) {
    if (stopped || !sb) return;

    // iOS ManagedMediaSource ends a starved live source: the <video> fires
    // 'ended'/'pause' and the SourceBuffer detaches, after which reading
    // sb.buffered throws. Catch that and rebuild the pipeline rather than dying.
    let buffered, haveBuf, start, end;
    try {
      buffered = sb.buffered;
      haveBuf = buffered.length > 0;
      start = haveBuf ? buffered.start(0) : 0;
      end = haveBuf ? buffered.end(buffered.length - 1) : 0;
    } catch (_) { return reconnectMse(); }

    if (video.ended) return reconnectMse();

    // ---- stall recovery (independent of sb.updating) ----
    if (startedPlay && video.readyState >= 1 && !video.paused) {
      const now = performance.now();
      const t = video.currentTime;
      if (t > lastT + 0.02) { lastT = t; lastAdvanceAt = now; lastSeekAt = 0; }
      const frozenMs = now - lastAdvanceAt;   // wall time since the playhead last moved
      const drift = end - t;
      if (frozenMs > HARD_STALL_MS) {
        // Playhead dead too long — appendBuffer wedged or the fetch stalled.
        // A seek can't revive a frozen pipeline; reopen the whole thing at live.
        return reconnectMse();
      }
      if (frozenMs > STALL_MS) {
        // Frozen but buffered video sits ahead — skip to the live cushion.
        // Throttled; if the seek doesn't take, frozenMs climbs to HARD_STALL_MS
        // and we reconnect instead.
        if (drift > 0.5 && now - lastSeekAt > 1500) {
          const to = end - TARGET_LAT;
          if (to > start && Math.abs(to - t) > 0.3) {
            try { video.currentTime = to; } catch (_) {}
            try { video.play().catch(() => {}); } catch (_) {}
          }
          lastSeekAt = now;
        }
      } else if (drift > MAX_DRIFT) {
        try { video.currentTime = end - TARGET_LAT; } catch (_) {}
      }
    }

    // ---- bounded memory (needs an idle buffer) ----
    if (sb.updating || !haveBuf) return;
    if (force || end - start > MAX_BUFFER) {
      const to = Math.max(start + 1, (video.currentTime || end) - 8);
      if (to > start) { try { sb.remove(start, to); } catch (_) {} }
    }
  }

  function cancelBody(resp) { try { resp.body.cancel(); } catch (_) {} }

  // Hard-stall recovery: drop the wedged MediaSource/SourceBuffer/fetch and
  // reopen a fresh one at the live edge. Reuses the MSE path (not MJPEG) so we
  // stay on H264; a brief reconnect blip beats a permanent freeze.
  function reconnectMse() {
    if (stopped || reconnectTimer) return;
    emitWait();
    const now = performance.now();
    const wait = Math.max(200, RECONNECT_MIN_MS - (now - lastReconnectAt));
    lastReconnectAt = now + wait;
    cleanupMse();
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!stopped) useMse();
    }, wait);
  }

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
  // iOS suspends a backgrounded PWA: JS timers stop and the <video> freezes in
  // place. On return to foreground the MSE buffer is stale (stuck far behind a
  // live edge that moved on without us) and nothing restarts it — the classic
  // "came back and it's frozen forever". So when we become visible again, reopen
  // the stream at live. (WebRTC/MJPEG resume on their own; this targets MSE.)
  function onVisibility() {
    if (stopped) return;
    if (!document.hidden && !usingImg && !rtc && (sb || ms || reconnectTimer)) reconnectMse();
  }
  document.addEventListener('visibilitychange', onVisibility);

  emitWait();
  if (webrtc && RTC_OK && REMOTE && H264_TYPES.has(cam.type)) useWebRTC();
  else if (MSE_OK && H264_TYPES.has(cam.type)) useMse();
  else useImg();

  return {
    stop() {
      stopped = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      if (imgWatch) { clearTimeout(imgWatch); imgWatch = null; }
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
