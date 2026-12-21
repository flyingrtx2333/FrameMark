"""Pure, offline-testable App Store Connect paging validation. No credentials or HTTP here."""
from __future__ import annotations

from collections.abc import Callable
from urllib.parse import parse_qs, urlencode, urlsplit

HOST = "api.appstoreconnect.apple.com"


def build_page_path(link: str, app_id: str) -> str:
    if not isinstance(link, str) or not link or any(ord(char) < 32 for char in link):
        raise ValueError("Invalid build page link")
    parsed = urlsplit(link)
    if parsed.scheme or parsed.netloc:
        if parsed.scheme != "https" or parsed.netloc != HOST:
            raise ValueError("Refusing pagination outside the App Store Connect HTTPS origin")
    if parsed.path != "/v1/builds" or parsed.fragment:
        raise ValueError("Unexpected pagination resource")
    query = parse_qs(parsed.query, keep_blank_values=True)
    if query.get("filter[app]") != [app_id]:
        raise ValueError("Pagination changed or omitted the app filter")
    return parsed.path + "?" + parsed.query


def maximum_build(fetch: Callable[[str], dict], app_id: str, *, max_pages: int = 200) -> int:
    if not isinstance(app_id, str) or not app_id.isascii() or not app_id.isdigit() or max_pages < 1:
        raise ValueError("Invalid app ID or page limit")
    page_path = "/v1/builds?" + urlencode({"filter[app]": app_id, "limit": 200})
    visited: set[str] = set()
    maximum = 0
    for _ in range(max_pages):
        page_path = build_page_path(page_path, app_id)
        if page_path in visited:
            raise ValueError("Cyclic build pagination")
        visited.add(page_path)
        page = fetch(page_path)
        if not isinstance(page, dict) or not isinstance(page.get("data"), list):
            raise ValueError("Malformed build page; refusing to guess a build number")
        for item in page["data"]:
            if not isinstance(item, dict) or item.get("type") != "builds":
                raise ValueError("Unexpected build resource")
            value = item.get("attributes", {}).get("version")
            if not isinstance(value, str) or not value.isascii() or not value.isdigit() or len(value) > 12:
                raise ValueError("Expected the project's integer build numbering; manual review required")
            maximum = max(maximum, int(value))
        links = page.get("links", {})
        if not isinstance(links, dict):
            raise ValueError("Malformed page links")
        next_link = links.get("next")
        if next_link is None:
            return maximum
        page_path = build_page_path(next_link, app_id)
    raise ValueError("Build page limit reached; refusing incomplete results")
