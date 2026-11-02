"""Bounded multi-page crawl: duplicates, broken links/pages, freshness.

All free, same-host only, hard caps everywhere. Failures are findings,
never fatal to the audit.
"""

import logging
import re
import time
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urljoin, urlparse

import httpx
from bs4 import BeautifulSoup

import seo

log = logging.getLogger("agentbox-seo.crawl")
UA = seo.UA
MAX_PAGES = 12
MAX_LINKS = 30
WORKERS = 8
LOC_RE = re.compile(r"<loc>\s*([^<]+?)\s*</loc>")
LASTMOD_RE = re.compile(r"<loc>\s*([^<]+?)\s*</loc>\s*(?:<lastmod>\s*([^<]+?)\s*</lastmod>)?")


def _same_host(url: str, host: str) -> bool:
    try:
        return urlparse(url).netloc.lower() == host
    except ValueError:
        return False


def collect_locs(sitemap_urls: list, origin: str, host: str, limit: int):
    """(locs, lastmods) same-host URLs from sitemaps (descends one index level)."""
    locs, lastmods = [], {}

    def pull(xml: str):
        for m in LASTMOD_RE.finditer(xml):
            u = m.group(1).strip()
            if _same_host(u, host) and u not in locs and len(locs) < limit * 3:
                locs.append(u)
                if m.group(2):
                    lastmods[u] = m.group(2).strip()[:10]

    for sm in sitemap_urls[:3]:
        try:
            r = httpx.get(sm, headers={"User-Agent": UA}, timeout=20)
            if r.status_code != 200:
                continue
            if "<sitemapindex" in r.text:
                for child in LOC_RE.findall(r.text)[:3]:
                    child = child.strip()
                    if _same_host(child, host):
                        try:
                            rc = httpx.get(child, headers={"User-Agent": UA}, timeout=20)
                            if rc.status_code == 200:
                                pull(rc.text)
                        except httpx.RequestError:
                            continue
            else:
                pull(r.text)
        except httpx.RequestError:
            continue
    return locs[:limit], lastmods


def fetch_light(url: str) -> dict:
    try:
        r = httpx.get(url, headers={"User-Agent": UA}, timeout=12,
                      follow_redirects=True)
        if r.status_code != 200 or not r.text:
            return {"url": url, "status": r.status_code, "ok": False}
        soup = BeautifulSoup(r.text, "html.parser")
        title = soup.title.string.strip() if soup.title and soup.title.string else ""
        desc_tag = soup.find("meta", attrs={"name": "description"})
        for tag in soup(["script", "style"]):
            tag.decompose()
        return {"url": str(r.url), "status": 200, "ok": True, "title": title,
                "title_len": len(title),
                "description": (desc_tag.get("content", "").strip() if desc_tag else ""),
                "h1": len(soup.find_all("h1")),
                "words": len(soup.get_text(" ", strip=True).split())}
    except httpx.RequestError as e:
        return {"url": url, "status": None, "ok": False, "error": str(e)[:120]}


def check_links(page_url: str, html: str, host: str, limit: int) -> list:
    soup = BeautifulSoup(html, "html.parser")
    targets = []
    for a in soup.find_all("a", href=True):
        href = a["href"].strip()
        if not href or href.startswith(("#", "javascript:", "mailto:", "tel:")):
            continue
        abs_url = urljoin(page_url, href).split("#")[0]
        if _same_host(abs_url, host) and abs_url not in targets:
            targets.append(abs_url)
        if len(targets) >= limit:
            break

    def head(u: str) -> dict:
        try:
            r = httpx.head(u, headers={"User-Agent": UA}, timeout=8,
                           follow_redirects=True)
            if r.status_code in (405, 501):
                r = httpx.get(u, headers={"User-Agent": UA}, timeout=8,
                              follow_redirects=True)
            return {"url": u, "status": r.status_code,
                    "broken": r.status_code >= 400}
        except httpx.RequestError:
            return {"url": u, "status": None, "broken": True}

    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        results = list(pool.map(head, targets))
    return [x for x in results if x["broken"]]


def crawl_site(origin: str, host: str, main_html: str, sitemap_urls: list,
               max_pages: int = MAX_PAGES) -> dict:
    t0 = time.time()
    locs, lastmods = collect_locs(sitemap_urls, origin, host, max_pages)
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        pages = list(pool.map(fetch_light, locs))
    ok_pages = [p for p in pages if p.get("ok")]

    def dupes(key):
        seen, out = {}, []
        for p in ok_pages:
            v = (p.get(key) or "").strip().lower()
            if not v:
                continue
            if v in seen:
                out.append({"value": p.get(key)[:120], "urls": [seen[v], p["url"]]})
            else:
                seen[v] = p["url"]
        return out

    stale, fresh = 0, 0
    now = time.time()
    for u, lm in lastmods.items():
        try:
            ts = time.mktime(time.strptime(lm, "%Y-%m-%d"))
            if (now - ts) > 365 * 86400:
                stale += 1
            else:
                fresh += 1
        except ValueError:
            pass

    broken_links = check_links(origin, main_html, host, MAX_LINKS)
    return {
        "pages_crawled": len(ok_pages), "pages_attempted": len(locs),
        "elapsed_ms": int((time.time() - t0) * 1000),
        "broken_pages": [{"url": p["url"], "status": p.get("status")}
                         for p in pages if not p.get("ok")][:10],
        "duplicate_titles": dupes("title")[:10],
        "duplicate_descriptions": dupes("description")[:10],
        "thin_pages": [{"url": p["url"], "words": p.get("words", 0)}
                       for p in ok_pages if p.get("words", 0) < 300][:10],
        "missing_titles": [p["url"] for p in ok_pages if not p.get("title")][:10],
        "broken_internal_links": broken_links[:15],
        "freshness": {"with_lastmod": len(lastmods), "fresh_lt_1y": fresh,
                      "stale_gt_1y": stale},
    }
