"""Async SIIM client. GET only. The apikey is only ever sent to hackathon.siim.org."""
import asyncio
import os
import random
import time
from pathlib import Path
from urllib.parse import urlsplit

import httpx
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[2]
load_dotenv(ROOT / ".env")

HOST = "hackathon.siim.org"
BASE = f"https://{HOST}"
FHIR = f"{BASE}/fhir"
DICOMWEB = f"{BASE}/dicomweb"
INTERNAL_PREFIX = "http://localhost:8080/fhir"

MAX_CONCURRENT = 4
MIN_INTERVAL = 1 / 14  # a little under 15 req/s


class SiimError(RuntimeError):
    pass


class SiimClient:
    def __init__(self) -> None:
        self._client: httpx.AsyncClient | None = None
        self._sem = asyncio.Semaphore(MAX_CONCURRENT)
        self._rate_lock = asyncio.Lock()
        self._next_slot = 0.0
        self.network_requests = 0

    def _key(self) -> str:
        key = os.environ.get("SIIM_API_KEY")
        if not key:
            raise SiimError("SIIM_API_KEY is not set (put it in the repo-root .env)")
        return key

    async def _throttle(self) -> None:
        async with self._rate_lock:
            now = time.monotonic()
            wait = self._next_slot - now
            self._next_slot = max(now, self._next_slot) + MIN_INTERVAL
        if wait > 0:
            await asyncio.sleep(wait)

    async def get(self, url: str, accept: str, params: dict | None = None) -> httpx.Response:
        """GET one URL (absolute, or path starting with /). Retries 429 and 5xx."""
        if url.startswith("/"):
            url = BASE + url
        assert urlsplit(url).hostname == HOST, "refusing to send the key to another host"
        assert urlsplit(url).scheme == "https"
        if self._client is None:
            self._client = httpx.AsyncClient(timeout=httpx.Timeout(600, connect=30), follow_redirects=False)
        headers = {"apikey": self._key(), "Accept": accept}
        max_attempts = 5
        for attempt in range(1, max_attempts + 1):
            async with self._sem:
                await self._throttle()
                self.network_requests += 1
                try:
                    resp = await self._client.get(url, params=params, headers=headers)
                except httpx.TransportError:  # dropped connection / timeout: back off and retry
                    if attempt == max_attempts:
                        raise
                    await asyncio.sleep(5 * attempt)
                    continue
            code = resp.status_code
            if code == 429 or code in (502, 503, 504):
                if attempt == max_attempts:
                    break
                ra = resp.headers.get("Retry-After", "")
                delay = int(ra) if ra.isdigit() else min(30 * attempt, 60)
                await asyncio.sleep(delay + random.uniform(0, 1))
                continue
            if code in (403, 413):
                raise SiimError(f"HTTP {code} from SIIM server for {urlsplit(url).path}; stopping")
            return resp
        raise SiimError(f"HTTP {code} persists after {max_attempts} attempts for {urlsplit(url).path}")

    async def aclose(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None


def rewrite_next(url: str) -> str:
    if url.startswith(INTERNAL_PREFIX):
        rest = url[len(INTERNAL_PREFIX):]
        return FHIR + ("/" + rest if rest.startswith("?") else rest)  # /fhir?x 301-redirects; /fhir/?x works
    return url


client = SiimClient()
