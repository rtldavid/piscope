/* Feed player that plays a camera over WebRTC, MSE (fragmented MP4) or MJPEG, best first.
 * createFeed() binds a <video> and <img>, falls back on failure and returns a controller with stop(). */
const REMOTE = location.hostname.endsWith('.ts.net');
const RTC_OK = typeof RTCPeerConnection !== 'undefined';

const HAS_MS = typeof MediaSource !== 'undefined';
const MMS = (typeof self !== 'undefined' && self.ManagedMediaSource) || null;
const MS_IMPL = HAS_MS ? MediaSource : MMS;
const USE_MANAGED = !HAS_MS && !!MMS;

const MSE_OK = !!MS_IMPL &&
  MS_IMPL.isTypeSupported('video/mp4; codecs="avc1.640029"');

const MAX_BUFFER = 30;
const PREBUFFER = 2.5;
const TARGET_LAT = 2.5;
const MAX_DRIFT = 8;
const STALL_MS = 1200;
const HARD_STALL_MS = 3500;
const RECONNECT_MIN_MS = 2500;
const RETRY_MS = 15000;

const ALLOW_MJPEG_FALLBACK = true;

function createFeed(video, img, cam, { onLive, onError, onMode, onWait, webrtc } = {}) {
  let stopped = false, usingImg = false;
  let ms = null, sb = null, reader = null, abort = null, trimTimer = null, objUrl = null;
  let playWatch = null, reconnectTimer = null, started = false, imgWatch = null, retryTimer = null;
  let rtc = null, rtcWatch = null;
  let lastT = 0, lastAdvanceAt = 0, lastSeekAt = 0;
  let startedPlay = false, lastReconnectAt = 0;
  const queue = [];

  const { h264, lo, streamId, mjpegId } = feedStreams(cam, REMOTE);

  function emitLive() { if (!stopped && onLive) onLive(); }
  function emitError() { if (!stopped && onError) onError(); }
  function emitWait() { if (!stopped && onWait) onWait(); }
  function emitMode(base) { if (!stopped && onMode) onMode(lo ? `${base} 480p` : base); }
  function onPlaying() {
    started = true;
    lastT = video.currentTime; lastAdvanceAt = performance.now(); lastSeekAt = 0;
    emitMode('H264'); emitLive();
  }

  function useImg() {
    if (usingImg) return;
    usingImg = true;
    video.classList.add('hidden');
    try { video.srcObject = null; } catch (_) {}
    video.removeAttribute('src');
    let painted = false;
    if (imgWatch) clearTimeout(imgWatch);
    imgWatch = setTimeout(() => {
      if (stopped || painted) return;
      img.onload = img.onerror = null;
      img.removeAttribute('src');
      emitError();
      scheduleRetry();
    }, 10000);
    img.onload = () => {
      painted = true;
      if (imgWatch) { clearTimeout(imgWatch); imgWatch = null; }
      emitLive();
    };
    img.onerror = () => {
      if (imgWatch) { clearTimeout(imgWatch); imgWatch = null; }
      emitError();
      scheduleRetry();
    };
    img.classList.remove('hidden');
    emitMode('MJPEG');
    img.src = `/proxy/stream.mjpeg?src=${encodeURIComponent(mjpegId)}&_=${Date.now()}`;
  }

  function fallback() {
    if (stopped) return;
    emitWait();
    cleanupMse();
    if (ALLOW_MJPEG_FALLBACK) { useImg(); return; }
    reconnectTimer = setTimeout(() => { if (!stopped) useMse(); }, 800);
  }

  async function useWebRTC() {
    let pc;
    try {
      pc = new RTCPeerConnection({ iceServers: [], bundlePolicy: 'max-bundle' });
    } catch (_) { return rtcFallback(); }
    rtc = pc;
    started = false;
    video.classList.remove('hidden');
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
      if (answer.startsWith('{')) { try { answer = (JSON.parse(answer).sdp || '').trim(); } catch (_) {} }
      if (stopped || !answer.startsWith('v=')) return rtcFallback();
      await pc.setRemoteDescription({ type: 'answer', sdp: answer });
    } catch (_) { return rtcFallback(); }

    rtcWatch = setTimeout(() => { if (!stopped && !started) rtcFallback(); }, 8000);
  }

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
    if (MSE_OK && h264) useMse();
    else useImg();
  }

  async function useMse() {
    started = false;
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
    video.autoplay = false;
    video.playsInline = true;

    ms = new MS_IMPL();
    if (USE_MANAGED) {
      try { video.disableRemotePlayback = true; } catch (_) {}
      try { video.srcObject = ms; } catch (_) { objUrl = video.src = URL.createObjectURL(ms); }
    } else {
      objUrl = video.src = URL.createObjectURL(ms);
    }
    video.addEventListener('error', fallback, { once: true });
    video.removeEventListener('playing', onPlaying);
    video.addEventListener('playing', onPlaying);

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
        if (done) return fallback();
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
        queue.unshift(chunk);
        trim(true);
      } else {
        fallback();
      }
    }
    maybeStart();
  }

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

  function trim(force) {
    if (stopped || !sb) return;

    let buffered, haveBuf, start, end;
    try {
      buffered = sb.buffered;
      haveBuf = buffered.length > 0;
      start = haveBuf ? buffered.start(0) : 0;
      end = haveBuf ? buffered.end(buffered.length - 1) : 0;
    } catch (_) { return reconnectMse(); }

    if (video.ended) return reconnectMse();

    if (startedPlay && video.readyState >= 1 && !video.paused) {
      const now = performance.now();
      const t = video.currentTime;
      if (t > lastT + 0.02) { lastT = t; lastAdvanceAt = now; lastSeekAt = 0; }
      const frozenMs = now - lastAdvanceAt;
      const drift = end - t;
      if (frozenMs > HARD_STALL_MS) {
        return reconnectMse();
      }
      if (frozenMs > STALL_MS) {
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

    if (sb.updating || !haveBuf) return;
    if (force || end - start > MAX_BUFFER) {
      const to = Math.max(start + 1, (video.currentTime || end) - 8);
      if (to > start) { try { sb.remove(start, to); } catch (_) {} }
    }
  }

  function cancelBody(resp) { try { resp.body.cancel(); } catch (_) {} }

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
    try { if (reader) reader.cancel().catch(() => {}); } catch (_) {}
    try { if (ms && ms.readyState === 'open') ms.endOfStream(); } catch (_) {}
    if (objUrl) { try { URL.revokeObjectURL(objUrl); } catch (_) {} objUrl = null; }
    sb = null; ms = null; reader = null; abort = null; queue.length = 0;
  }

  function onVisibility() {
    if (stopped) return;
    if (!document.hidden && !usingImg && !rtc && (sb || ms || reconnectTimer)) reconnectMse();
  }
  document.addEventListener('visibilitychange', onVisibility);

  function startLadder() {
    emitWait();
    if (webrtc && RTC_OK && REMOTE && h264) useWebRTC();
    else if (MSE_OK && h264) useMse();
    else useImg();
  }

  function scheduleRetry() {
    if (stopped || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (stopped) return;
      usingImg = false; started = false;
      img.onload = img.onerror = null;
      img.removeAttribute('src');
      startLadder();
    }, RETRY_MS);
  }

  startLadder();

  return {
    stop() {
      stopped = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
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
