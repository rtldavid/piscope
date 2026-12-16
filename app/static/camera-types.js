/* Camera type catalog mirroring stream_profile.py: labels, playback path, go2rtc stream names.
 * Shared by the viewer, the feed player and the admin page. */
const TYPE_LABEL = {
  ip: 'IP', rtsp: 'RTSP', bambu_x1: 'BAMBU X1', bambu_p1: 'BAMBU P1/A1',
  prusa_buddy: 'PRUSA', custom: 'CUSTOM',
};

const H264_TYPES = new Set(['bambu_x1', 'bambu_p1', 'prusa_buddy', 'rtsp', 'custom']);

function isTranscodedIp(c) {
  return c.type === 'ip' && !!c.transcode && c.transcode !== 'off';
}

function isH264(c) {
  return H264_TYPES.has(c.type) || isTranscodedIp(c);
}

function feedStreams(cam, remote) {
  const xcode = isTranscodedIp(cam);
  const h264 = isH264(cam);
  const lo = remote && cam.remote_quality === 'low' && h264;
  return {
    h264,
    lo,
    streamId: lo ? `${cam.id}_lo` : (xcode ? `${cam.id}_h264` : cam.id),
    mjpegId: H264_TYPES.has(cam.type) ? `${cam.id}_mjpeg` : cam.id,
  };
}
