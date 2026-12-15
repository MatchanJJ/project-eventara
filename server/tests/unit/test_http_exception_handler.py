"""Unit tests for main.py's HTTPException handler: the error body and the headers it keeps."""

import json

from fastapi import HTTPException, status
from starlette.requests import Request

from main import app, http_exception_handler


def _request() -> Request:
    return Request({"type": "http", "method": "POST", "path": "/auth/login", "headers": []})


async def test_keeps_retry_after_from_rate_limit():
    """A 429 keeps its Retry-After header, so clients know when to try again."""
    exc = HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Too many login attempts", headers={"Retry-After": "42"})

    response = await http_exception_handler(_request(), exc)

    assert response.status_code == 429
    assert response.headers["retry-after"] == "42"
    assert response.body == b'{"success":false,"message":"Too many login attempts"}'


async def test_without_headers_returns_body_only():
    """An exception without headers still gets the usual error body."""
    response = await http_exception_handler(_request(), HTTPException(status.HTTP_404_NOT_FOUND, "Event not found"))

    assert response.status_code == 404
    assert "retry-after" not in response.headers
    assert response.body == b'{"success":false,"message":"Event not found"}'


async def _get(path: str) -> tuple[int, dict[str, str], bytes]:
    """Send one GET through the ASGI app, without the lifespan (no database or Redis)."""
    scope = {
        "type": "http",
        "method": "GET",
        "path": path,
        "raw_path": path.encode(),
        "query_string": b"",
        "headers": [(b"host", b"test")],
        "scheme": "http",
        "server": ("test", 80),
        "client": ("127.0.0.1", 1),
        "http_version": "1.1",
        "root_path": "",
    }
    messages = []

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        messages.append(message)

    await app(scope, receive, send)
    start = next(m for m in messages if m["type"] == "http.response.start")
    headers = {k.decode().lower(): v.decode() for k, v in start["headers"]}
    body = b"".join(m.get("body", b"") for m in messages if m["type"] == "http.response.body")
    return start["status"], headers, body


async def test_unauthenticated_request_gets_www_authenticate():
    """A secured route called without a token answers 401 with WWW-Authenticate: Bearer (RFC 6750)."""
    status_code, headers, body = await _get("/user/me/permissions")

    assert status_code == 401
    assert headers["www-authenticate"] == "Bearer"
    assert json.loads(body) == {"success": False, "message": "Not authenticated"}
