"""Public mode (PUBLIC_MODE=1): the app is exposed on the internet behind a proxy.
Settings API off, total budget default $30, an end time for live AI, and a per-IP rate limit for LLM-calling requests."""
import datetime
import logging
import os
import time
from collections import deque
from collections.abc import Callable

from fastapi import Request

log = logging.getLogger("llm")
ENDED = "Live AI has ended for this public demo."
TOO_MANY = "Too many requests from your network. Please try again in a minute."
LOCAL_ORIGINS = ["http://localhost:5180", "http://localhost:5173"]


def _on(name: str) -> bool:
    return os.environ.get(name, "").strip().lower() in ("1", "true", "yes", "on")


def enabled() -> bool:
    return _on("PUBLIC_MODE")


def live_until() -> datetime.datetime | None:
    """LIVE_UNTIL as an aware datetime. Unset -> None. A value that cannot be read counts as already ended (fail closed)."""
    raw = os.environ.get("LIVE_UNTIL", "").strip()
    if not raw:
        return None
    try:
        d = datetime.datetime.fromisoformat(raw)
    except ValueError:
        log.warning("LIVE_UNTIL is not a valid ISO datetime; treating live AI as ended")
        return datetime.datetime.min.replace(tzinfo=datetime.UTC)
    return d if d.tzinfo else d.replace(tzinfo=datetime.UTC)


def expired(now: datetime.datetime | None = None) -> bool:
    u = live_until()
    return u is not None and (now or datetime.datetime.now(datetime.UTC)) >= u


def cors_origins() -> list[str]:
    extra = os.environ.get("PUBLIC_ORIGIN", "").strip().rstrip("/")
    return LOCAL_ORIGINS + ([extra] if extra and extra != "*" else [])


def client_ip(request: Request) -> str:
    if _on("TRUST_PROXY"):
        first = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
        if first:
            return first
    return request.client.host if request.client else "unknown"


class RateLimiter:
    """At most `per_minute` requests per 60 s and `per_day` per 24 h, per key (in memory)."""

    def __init__(self, per_minute: int = 6, per_day: int = 60, clock: Callable[[], float] = time.time):
        self.per_minute, self.per_day, self.clock = per_minute, per_day, clock
        self.hits: dict[str, deque[float]] = {}

    def allow(self, key: str) -> bool:
        now = self.clock()
        q = self.hits.setdefault(key, deque())
        while q and q[0] <= now - 86400:
            q.popleft()
        if len(q) >= self.per_day or sum(1 for t in q if t > now - 60) >= self.per_minute:
            return False
        q.append(now)
        if len(self.hits) > 20000:  # drop idle clients
            for k in [k for k, v in self.hits.items() if not v or v[-1] <= now - 86400]:
                del self.hits[k]
        return True


limiter = RateLimiter()


def gate(ip: str | None) -> tuple[int, str] | None:
    """Checked right before a request would call the LLM (not for cache hits). -> (http status, message) or None."""
    if expired():
        return 410, ENDED
    if enabled() and ip is not None and not limiter.allow(ip):
        return 429, TOO_MANY
    return None
