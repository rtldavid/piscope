# Stream profile of a camera: which go2rtc streams it needs and how the browser should play it.
# Names the companion MJPEG, H264 re-encode and low-res remote streams derived from a camera id.

H264_TYPES = {"bambu_x1", "bambu_p1", "prusa_buddy", "rtsp", "custom"}
TRANSCODE_MODES = ("off", "full", "720")


def mjpeg_stream_name(cam_id):
    return f"{cam_id}_mjpeg"


def lo_stream_name(cam_id):
    return f"{cam_id}_lo"


def h264_stream_name(cam_id):
    return f"{cam_id}_h264"


def all_stream_names(cam_id):
    return (cam_id, mjpeg_stream_name(cam_id), lo_stream_name(cam_id), h264_stream_name(cam_id))


def norm_transcode(v):
    return v if v in TRANSCODE_MODES else "off"


def transcoded_ip(cam):
    return cam.get("type") == "ip" and norm_transcode(cam.get("transcode")) != "off"


def is_h264(cam):
    return cam.get("type") in H264_TYPES or transcoded_ip(cam)


def wants_lo(cam):
    return cam.get("remote_quality") == "low" and is_h264(cam)
