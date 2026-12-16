# Per-client backoff for failed console logins.
# After three misses each attempt waits 2s, 4s, 8s and so on, capped at 15s, for 15 minutes.

import time

_fails = {}


def throttle(ip):
    count, last = _fails.get(ip, (0, 0.0))
    if time.time() - last > 900:
        count = 0
    if count >= 3:
        time.sleep(min(2 ** (count - 2), 15))
    return count


def record_failure(ip, count):
    _fails[ip] = (count + 1, time.time())


def clear(ip):
    _fails.pop(ip, None)
