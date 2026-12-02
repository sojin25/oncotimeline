"""Reject request bodies over 256 KB for /api/* (Content-Length first, then the bytes actually received)."""
import json

MAX_BODY = 256 * 1024
MESSAGE = "Request too large."


class BodySizeLimit:
    def __init__(self, app, limit: int = MAX_BODY):
        self.app, self.limit = app, limit

    async def _reject(self, send) -> None:
        body = json.dumps({"message": MESSAGE}).encode()
        await send({"type": "http.response.start", "status": 413,
                    "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]})
        await send({"type": "http.response.body", "body": body})

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope["path"].startswith("/api/"):
            return await self.app(scope, receive, send)
        for k, v in scope["headers"]:
            if k == b"content-length":
                try:
                    if int(v) > self.limit:
                        return await self._reject(send)
                except ValueError:
                    return await self._reject(send)
        # the header can lie or be absent (chunked): count what really arrives, buffer up to the limit, then replay
        msgs, size = [], 0
        while True:
            m = await receive()
            if m["type"] != "http.request":  # disconnect
                return
            msgs.append(m)
            size += len(m.get("body", b""))
            if size > self.limit:
                return await self._reject(send)
            if not m.get("more_body"):
                break
        it = iter(msgs)

        async def replay():
            try:
                return next(it)
            except StopIteration:
                return await receive()
        await self.app(scope, replay, send)
