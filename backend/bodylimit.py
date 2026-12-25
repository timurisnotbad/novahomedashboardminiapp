"""No request may be larger than it can sensibly be.

FastAPI reads a whole JSON body into memory before it even looks who is asking, so one stranger sending hundreds of
megabytes could take the server's memory. Files of a chat go through routes that count the bytes themselves; the
WhatsApp bridge talks to us from the same machine and is not limited."""
import re

JSON_MAX = 8 * 1024 * 1024
FILE_MAX = 35 * 1024 * 1024
FILES = re.compile(r"/api/inbox/")  # chat files: up to 30 MB, the routes check who asks before reading


class BodyLimit:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["method"] in ("GET", "HEAD", "OPTIONS"):
            return await self.app(scope, receive, send)
        h = {k.lower(): v for k, v in scope["headers"]}
        if (scope.get("client") or ("",))[0] in ("127.0.0.1", "::1") and not (h.keys() & {b"x-forwarded-for", b"cf-connecting-ip"}):
            return await self.app(scope, receive, send)
        is_json = b"json" in h.get(b"content-type", b"json")
        limit = FILE_MAX if FILES.match(scope["path"]) and not is_json else JSON_MAX
        size = h.get(b"content-length", b"0")
        if not size.isdigit() or int(size) > limit:
            return await _refuse(send)
        seen, started, over = 0, False, False

        async def counted():
            nonlocal seen, over
            m = await receive()
            seen += len(m.get("body") or b"")
            if seen > limit:
                over = True
                return {"type": "http.disconnect"}  # the reader stops here, nothing more is collected
            return m

        async def watched(m):
            nonlocal started
            if over and not started:
                return
            started = True
            await send(m)

        try:
            await self.app(scope, counted, watched)
        except Exception:
            if not over:
                raise
        if over and not started:
            await _refuse(send)


async def _refuse(send):
    body = '{"detail":"Слишком большой запрос"}'.encode()
    await send({"type": "http.response.start", "status": 413, "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()), (b"connection", b"close")]})
    await send({"type": "http.response.body", "body": body})
