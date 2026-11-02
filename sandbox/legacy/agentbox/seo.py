"""SEO analysis core: fetch, technical checks, scoring. No LLM here (pure rules).

Two-source fetch:
- direct HTML (httpx) -> status, redirects, headers, meta/tags/structure
- Jina AI Reader (https://r.jina.ai/<url>) -> clean markdown for content/LLM use
  (best-effort: empty string on failure, technical checks still run)
"""

import json
import time
from urllib.parse import urljoin, urlparse

import httpx
from bs4 import BeautifulSoup

UA = "remote-dev-seo-agent/0.2 (+GMI AgentBox)"
FETCH_TIMEOUT = 20


def fetch_page(url: str) -> dict:
    """Direct HTML fetch with redirect + timing info. Raises ValueError."""
    if not url.startswith(("http://", "https://")):
        url = "https://" + url
    t0 = time.time()
    try:
        r = httpx.get(url, headers={"User-Agent": UA}, timeout=FETCH_TIMEOUT,
                      follow_redirects=True)
    except httpx.RequestError as e:
        raise ValueError(f"fetch failed: {e}")
    return {
        "url": url,
        "final_url": str(r.url),
        "status_code": r.status_code,
        "redirect_chain": [str(h.url) for h in r.history],
        "redirect_hops": [{"url": str(h.url), "status": h.status_code} for h in r.history],
        "sec_headers": {k: r.headers.get(k, "") for k in
                        ("x-robots-tag", "strict-transport-security",
                         "x-content-type-options", "content-security-policy")},
        "load_ms": int((time.time() - t0) * 1000),
        "size_bytes": len(r.content),
        "content_type": r.headers.get("content-type", ""),
        "html": r.text if r.status_code == 200 else "",
    }


def fetch_markdown(url: str) -> str:
    """Page-as-markdown via Jina Reader. Best-effort, '' on failure."""
    try:
        r = httpx.get("https://r.jina.ai/" + url.lstrip("/"),
                      headers={"User-Agent": UA}, timeout=25)
        if r.status_code == 200 and len(r.text.strip()) > 100:
            return r.text[:20000]
    except httpx.RequestError:
        pass
    return ""


def parse(html: str, base_url: str) -> dict:
    soup = BeautifulSoup(html, "html.parser")
    host = urlparse(base_url).netloc.lower()

    def meta(name=None, prop=None):
        tag = None
        if name:
            tag = soup.find("meta", attrs={"name": name})
        if tag is None and prop:
            tag = soup.find("meta", attrs={"property": prop})
        return (tag.get("content", "").strip() if tag else "")

    title = soup.title.string.strip() if soup.title and soup.title.string else ""
    desc = meta(name="description")
    canonical_tag = soup.find("link", rel="canonical")
    canonical = canonical_tag.get("href", "").strip() if canonical_tag else ""

    headings = {}
    for level in ("h1", "h2", "h3"):
        headings[level] = [h.get_text(" ", strip=True)[:200]
                           for h in soup.find_all(level)][:20]

    images, missing_alt = [], 0
    for img in soup.find_all("img"):
        alt = (img.get("alt") or "").strip()
        if not alt:
            missing_alt += 1
        images.append({"src": (img.get("src") or "")[:200], "alt": alt[:120],
                       "loading": (img.get("loading") or "").lower(),
                       "has_dimensions": bool(img.get("width") and img.get("height"))})

    internal, external, nofollow = 0, 0, 0
    for a in soup.find_all("a", href=True):
        href = a["href"].strip()
        if href.startswith(("#", "javascript:", "mailto:")) or not href:
            continue
        abs_url = urljoin(base_url, href)
        if urlparse(abs_url).netloc.lower() == host:
            internal += 1
        else:
            external += 1
        rel = " ".join(a.get("rel", [])).lower()
        if "nofollow" in rel:
            nofollow += 1

    generic_anchors = sum(1 for a in soup.find_all("a")
                          if a.get_text(" ", strip=True).lower()
                          in ("click here", "read more", "learn more", "here",
                              "more", "click", "link"))
    hreflang = [{"hreflang": (l.get("hreflang") or "").lower(),
                 "href": (l.get("href") or "")[:200]}
                for l in soup.find_all("link", rel="alternate")]
    http_subs = []
    for _tag, _attr in (("img", "src"), ("script", "src"), ("link", "href"),
                        ("source", "src"), ("video", "src")):
        for _el in soup.find_all(_tag, **{_attr: True}):
            _v = (_el.get(_attr) or "").strip()
            if _v.startswith("http://") and _v not in http_subs:
                http_subs.append(_v[:200])
    http_subs = http_subs[:15]

    og = {k: meta(prop=f"og:{k}") for k in ("title", "description", "image", "type", "url")}
    tw = {k: meta(name=f"twitter:{k}") for k in ("card", "title", "description", "image")}

    schema_types, jsonld_items = [], []
    for s in soup.find_all("script", type="application/ld+json"):
        try:
            data = json.loads(s.string or "")
        except (json.JSONDecodeError, TypeError):
            continue
        items = data if isinstance(data, list) else [data]
        for it in items:
            if isinstance(it, dict) and it.get("@type"):
                t = it["@type"]
                schema_types.extend(t if isinstance(t, list) else [t])
                if len(jsonld_items) < 5:
                    jsonld_items.append(
                        {k: (v if not isinstance(v, str) else v[:300])
                         for k, v in it.items() if k != "@context"})

    for tag in soup(["script", "style", "noscript"]):
        tag.decompose()
    visible = soup.get_text(" ", strip=True)
    words = visible.split()

    html_tag = soup.find("html")
    return {
        "title": title, "meta_description": desc, "canonical": canonical,
        "robots_meta": meta(name="robots"), "viewport": meta(name="viewport"),
        "lang": (html_tag.get("lang", "").strip() if html_tag else ""),
        "headings": headings, "images_total": len(images),
        "images_missing_alt": missing_alt, "images_sample": images[:10],
        "links_internal": internal, "links_external": external,
        "links_nofollow": nofollow, "open_graph": og, "twitter": tw,
        "schema_types": sorted(set(str(t) for t in schema_types)),
        "jsonld_items": jsonld_items, "hreflang": hreflang,
        "http_subresources": http_subs, "generic_anchors": generic_anchors,
        "word_count": len(words),
        "text_sample": " ".join(words[:800]),
    }


def keyword_stats(text: str, keywords: list) -> list:
    lowered = text.lower()
    total = max(len(text.split()), 1)
    out = []
    for kw in keywords[:10]:
        k = kw.lower().strip()
        if not k:
            continue
        out.append({"keyword": kw, "count": lowered.count(k),
                    "density_pct": round(100 * lowered.count(k) / total, 3)})
    return out


def technical_checks(page: dict, parsed: dict, extras: dict | None = None) -> tuple:
    """Returns (issues, technical_score). issue = {severity, code, message, fix}."""
    extras = extras or {}
    issues = []

    def add(sev, code, msg, fix):
        issues.append({"severity": sev, "code": code, "message": msg, "fix": fix})

    if page["status_code"] != 200:
        add("error", "http_status", f"HTTP {page['status_code']}",
            "Serve the URL with 200 or point the analysis at the final URL.")
    if len(page["redirect_chain"]) > 2:
        add("warning", "redirect_chain", f"{len(page['redirect_chain'])} redirects",
            "Collapse chains so the URL resolves in at most 1 hop.")
    if page["final_url"].startswith("http://"):
        add("error", "not_https", "Final URL is plain HTTP", "Serve over HTTPS with 301 from HTTP.")
    if page["load_ms"] > 3000:
        add("warning", "slow_ttfb", f"Fetch took {page['load_ms']}ms",
            "Cut server response time under ~600ms: cache, CDN, lighter backend.")
    if page["size_bytes"] > 2_000_000:
        add("warning", "heavy_page", f"HTML is {page['size_bytes'] // 1024}KB",
            "Trim inline CSS/JS, defer scripts, compress.")

    t = parsed["title"]
    if not t:
        add("error", "no_title", "Missing <title>", "Add a unique 30-60 char title with the primary keyword.")
    elif len(t) < 30 or len(t) > 60:
        add("warning", "title_length", f"Title is {len(t)} chars", "Rewrite to 30-60 chars, keyword near the front.")

    d = parsed["meta_description"]
    if not d:
        add("warning", "no_meta_description", "Missing meta description",
            "Add a 120-160 char description as ad copy for the snippet.")
    elif len(d) < 120 or len(d) > 160:
        add("warning", "meta_description_length", f"Description is {len(d)} chars",
            "Tighten to 120-160 chars with keyword + call to action.")

    h1s = parsed["headings"]["h1"]
    if len(h1s) != 1:
        add("warning", "h1_count", f"Found {len(h1s)} H1s", "Use exactly one H1 matching search intent.")
    if not parsed["headings"]["h2"]:
        add("info", "no_h2", "No H2 subheadings", "Break content into H2 sections per subtopic.")

    if parsed["images_total"] and parsed["images_missing_alt"]:
        add("warning", "image_alt",
            f"{parsed['images_missing_alt']}/{parsed['images_total']} images lack alt",
            "Give every meaningful image a descriptive alt with keywords where natural.")

    if not parsed["canonical"]:
        add("warning", "no_canonical", "No canonical tag", "Add self-referencing canonical to the final URL.")
    if "noindex" in parsed["robots_meta"].lower():
        add("error", "noindex", "robots meta blocks indexing", "Remove noindex if the page should rank.")
    if not parsed["viewport"]:
        add("error", "no_viewport", "No viewport meta tag", "Add width=device-width, initial-scale=1.")
    if not parsed["lang"]:
        add("warning", "no_lang", "Missing html lang", "Set lang so screen readers and engines parse locale.")
    if not parsed["open_graph"]["title"] or not parsed["open_graph"]["description"]:
        add("info", "weak_og", "Incomplete Open Graph tags", "Set og:title/description/image for social shares.")
    if not parsed["schema_types"]:
        add("info", "no_schema", "No JSON-LD structured data", "Add fitting schema (Article, Product, FAQ...) for rich results.")
    if parsed["word_count"] < 300:
        add("warning", "thin_content", f"Only {parsed['word_count']} words",
            "Expand past ~800 words covering subtopics competitors address.")

    hops = page.get("redirect_hops", [])
    if any(h.get("status") in (302, 307) for h in hops) and page["status_code"] == 200:
        add("info", "temporary_redirect", "Chain uses 302/307 for a settled URL",
            "Use 301 for permanent moves so equity consolidates.")
    xr = page.get("sec_headers", {}).get("x-robots-tag", "").lower()
    if "noindex" in xr or xr.strip() == "none":
        add("error", "xrobots_noindex", "X-Robots-Tag blocks indexing",
            "Remove noindex from response headers if the page should rank.")
    cc = extras.get("canonical_check", {})
    if parsed["canonical"] and cc.get("checked"):
        if cc.get("status") != 200:
            add("error" if cc.get("status") else "warning", "canonical_bad",
                f"Canonical target returns {cc.get('status') or 'unreachable'}",
                "Point canonical at a live 200 URL or remove it.")
        elif not cc.get("self", True):
            add("info", "canonical_elsewhere", "Canonical points at a different URL",
                "Ensure that target is indexable and self-canonical.")
    subs = parsed.get("http_subresources", [])
    if subs and page["final_url"].startswith("https://"):
        add("error", "mixed_content", f"{len(subs)} http:// subresources (e.g. {subs[0][-60:]})",
            "Serve every subresource over HTTPS.")
    audit = extras.get("images_audit", [])
    heavy = [i for i in audit if (i.get("bytes") or 0) > 500_000]
    if heavy:
        biggest = max(i["bytes"] for i in heavy) // 1024
        add("warning", "heavy_images", f"{len(heavy)} images over 500KB (max {biggest}KB)",
            "Compress, resize, serve WebP/AVIF with srcset.")
    nodims = [i for i in audit if not i.get("has_dimensions")]
    if nodims:
        add("warning", "image_dims", f"{len(nodims)} images lack width/height",
            "Set dimensions to prevent layout shift (CLS).")
    for f in extras.get("jsonld_findings", [])[:3]:
        add("warning", "schema_fields",
            f"{f['type']} missing {', '.join(f['missing'])}",
            "Complete required properties for rich-result eligibility.")
    hl = parsed.get("hreflang", [])
    if hl and not any(h.get("hreflang") == "x-default" for h in hl):
        add("info", "no_x_default", "hreflang set lacks x-default",
            "Add an x-default fallback for unmatched locales.")
    sec = page.get("sec_headers", {})
    if page["final_url"].startswith("https://") and not sec.get("strict-transport-security"):
        add("warning", "no_hsts", "No HSTS header",
            "Send Strict-Transport-Security to lock HTTPS.")
    if not sec.get("x-content-type-options"):
        add("info", "no_nosniff", "No X-Content-Type-Options header",
            "Send nosniff to block MIME-sniffing attacks.")
    gap = extras.get("js_gap", {})
    if gap.get("raw_words", 0) > 200 and gap.get("rendered_ratio", 1) < 0.5:
        add("warning", "js_content_gap",
            f"Rendered text ({gap.get('rendered_words')}) is <50% of HTML text",
            "Server-render key content so crawlers see it without JS.")
    if extras.get("soft404", {}).get("soft_404"):
        add("warning", "soft_404", "Random URL returns 200",
            "Return true 404s for missing pages.")
    ga = parsed.get("generic_anchors", 0)
    if ga:
        add("info", "generic_anchors", f"{ga} generic anchors ('click here'...)",
            "Use descriptive anchor text with topical keywords.")

    score = 100
    for i in issues:
        score -= {"error": 15, "warning": 5, "info": 1}[i["severity"]]
    return issues, max(score, 0)


def analyze_url(url: str, keywords: list | None = None) -> dict:
    """Full rule-based pass. Raises ValueError on fetch failure."""
    page = fetch_page(url)
    parsed = parse(page["html"], page["final_url"]) if page["html"] else {}
    if not parsed:
        raise ValueError(f"no parseable HTML (HTTP {page['status_code']})")
    origin = "/".join(page["final_url"].split("/")[:3])
    extras = {
        "canonical_check": verify_canonical(parsed["canonical"], page["final_url"]),
        "images_audit": audit_images(parsed["images_sample"], page["final_url"]),
        "jsonld_findings": validate_jsonld(parsed["jsonld_items"]),
        "soft404": check_soft404(origin),
    }
    kw = keyword_stats(parsed["text_sample"], keywords or [])
    markdown = fetch_markdown(page["final_url"])
    md_words = len(markdown.split())
    extras["js_gap"] = {"raw_words": parsed["word_count"], "rendered_words": md_words,
                        "rendered_ratio": round(md_words / max(parsed["word_count"], 1), 2)}
    extras["serp"] = {"title_truncated": len(parsed["title"]) > 60,
                      "desc_truncated": len(parsed["meta_description"]) > 155}
    issues, tech_score = technical_checks(page, parsed, extras)
    return {
        "url": page["url"], "final_url": page["final_url"],
        "fetched_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "status_code": page["status_code"], "redirect_chain": page["redirect_chain"],
        "load_ms": page["load_ms"], "size_bytes": page["size_bytes"],
        "title": {"text": parsed["title"], "length": len(parsed["title"])},
        "meta_description": {"text": parsed["meta_description"],
                             "length": len(parsed["meta_description"])},
        "canonical": parsed["canonical"], "robots_meta": parsed["robots_meta"],
        "viewport": parsed["viewport"], "lang": parsed["lang"],
        "headings": parsed["headings"],
        "images": {"total": parsed["images_total"],
                   "missing_alt": parsed["images_missing_alt"],
                   "sample": parsed["images_sample"]},
        "links": {"internal": parsed["links_internal"],
                  "external": parsed["links_external"],
                  "nofollow": parsed["links_nofollow"]},
        "open_graph": parsed["open_graph"], "twitter": parsed["twitter"],
        "schema_types": parsed["schema_types"], "word_count": parsed["word_count"],
        "keywords": kw, "issues": issues, "technical_score": tech_score,
        "redirect_hops": page["redirect_hops"], "sec_headers": page["sec_headers"],
        "canonical_check": extras["canonical_check"],
        "images_audit": extras["images_audit"],
        "jsonld_findings": extras["jsonld_findings"],
        "hreflang": parsed["hreflang"],
        "http_subresources": parsed["http_subresources"],
        "generic_anchors": parsed["generic_anchors"],
        "soft404": extras["soft404"], "js_gap": extras["js_gap"],
        "serp": extras["serp"],
        "content_markdown_chars": len(markdown),
        "_markdown": markdown, "_text_sample": parsed["text_sample"],
        "_html": page["html"],
    }


IANA_RDAP = "https://data.iana.org/rdap/dns.json"
_rdap_servers: dict = {}
STOPWORDS = {"the", "and", "for", "with", "your", "you", "our", "from",
             "best", "top", "buy", "online", "free", "new", "all", "are"}


def _rdap_server(tld: str) -> str:
    if tld not in _rdap_servers:
        try:
            r = httpx.get(IANA_RDAP, timeout=15).json()
            for suffixes, servers in r.get("services", []):
                for s in suffixes:
                    _rdap_servers.setdefault(s.lower(), servers[0])
        except (httpx.RequestError, ValueError, KeyError):
            pass
    return _rdap_servers.get(tld, "")


def domain_signals(domain: str, origin: str) -> dict:
    """Age (RDAP), robots/sitemap audit. Never fakes authority metrics."""
    domain = domain.lower()
    out: dict = {"domain": domain, "age_days": None, "registered": None,
                 "expires": None, "robots": {}, "sitemaps": []}
    tld = domain.rsplit(".", 1)[-1] if "." in domain else ""
    base = _rdap_server(tld)
    if base:
        try:
            d = httpx.get(f"{base.rstrip('/')}/domain/{domain}",
                          timeout=15).json()
            for ev in d.get("events", []):
                if ev.get("eventAction") == "registration":
                    out["registered"] = ev.get("eventDate", "")[:10]
                elif ev.get("eventAction") == "expiration":
                    out["expires"] = ev.get("eventDate", "")[:10]
            if out["registered"]:
                try:
                    reg = time.strptime(out["registered"], "%Y-%m-%d")
                    out["age_days"] = max(0, int((time.time() - time.mktime(reg)) // 86400))
                except ValueError:
                    pass
        except (httpx.RequestError, ValueError, KeyError):
            pass
    try:
        r = httpx.get(origin.rstrip("/") + "/robots.txt",
                      headers={"User-Agent": UA}, timeout=15)
        if r.status_code == 200 and r.text.strip():
            disallows = [ln.split(":", 1)[1].strip() for ln in r.text.splitlines()
                         if ln.strip().lower().startswith("disallow:")]
            sm_refs = [ln.split(":", 1)[1].strip() for ln in r.text.splitlines()
                       if ln.strip().lower().startswith("sitemap:")]
            out["robots"] = {"present": True, "disallow_count": len(disallows),
                             "disallows_sample": disallows[:10], "sitemap_refs": sm_refs}
        else:
            out["robots"] = {"present": False}
    except httpx.RequestError:
        out["robots"] = {"present": None}
    refs = out["robots"].get("sitemap_refs") or [origin.rstrip("/") + "/sitemap.xml"]
    for ref in refs[:3]:
        out["sitemaps"].append(_read_sitemap(ref))
    out["openpagerank"] = _openpagerank(domain)
    return out


def _read_sitemap(url: str) -> dict:
    try:
        r = httpx.get(url, headers={"User-Agent": UA}, timeout=20)
        if r.status_code != 200 or "<url" not in r.text and "<sitemap" not in r.text:
            return {"url": url, "reachable": False}
        locs = r.text.count("<loc>")
        if "<sitemapindex" in r.text:
            return {"url": url, "reachable": True, "type": "index",
                    "child_sitemaps": min(locs, 500)}
        return {"url": url, "reachable": True, "type": "urlset",
                "url_count": min(locs, 50000)}
    except httpx.RequestError:
        return {"url": url, "reachable": False}


def _openpagerank(domain: str) -> dict:
    """Free OpenPageRank rank 0-10. Needs OPENPAGERANK_KEY; skipped without it."""
    import os
    key = os.environ.get("OPENPAGERANK_KEY", "")
    if not key:
        return {"status": "not_connected",
                "note": "Free key at openpagerank.com; set OPENPAGERANK_KEY"}
    try:
        r = httpx.get("https://openpagerank.com/api/v1.0/getPageRank",
                      params={"domains[]": domain},
                      headers={"API-OPR": key}, timeout=20).json()
        rows = r.get("response") or []
        if rows:
            return {"status": "ok", "rank_0_10": rows[0].get("page_rank_decimal"),
                    "rank_integer": rows[0].get("page_rank_integer")}
    except (httpx.RequestError, ValueError, KeyError):
        pass
    return {"status": "error"}


def keyword_ideas(seeds: list, title: str) -> list:
    """Google Autocomplete suggestions (free, no key) for up to 4 seeds."""
    words = [w.strip(".,!?()\"'").lower() for w in title.split()]
    auto = []
    for s in (seeds or [])[:4]:  # user keywords first: they outrank title words
        if s and s.lower() not in auto:
            auto.append(s.lower())
    for w in words:
        if len(w) > 3 and w not in STOPWORDS and w not in auto:
            auto.append(w)
    auto = auto[:8]
    ideas: list = []
    for seed in auto[:4]:
        try:
            r = httpx.get("https://suggestqueries.google.com/complete/search",
                          params={"client": "firefox", "q": seed}, timeout=15)
            for s in r.json()[1][:8]:
                if s.lower() not in ideas:
                    ideas.append(s.lower())
        except (httpx.RequestError, ValueError, IndexError):
            continue
        if len(ideas) >= 12:
            break
    return ideas[:12]


JSONLD_REQUIRED = {
    "Article": ["headline", "datePublished"],
    "BlogPosting": ["headline", "datePublished"],
    "NewsArticle": ["headline", "datePublished"],
    "Product": ["name"],
    "FAQPage": ["mainEntity"],
    "BreadcrumbList": ["itemListElement"],
    "Organization": ["name"],
    "WebSite": ["name"],
    "HowTo": ["name", "step"],
    "Recipe": ["name", "recipeIngredient"],
}


def validate_jsonld(items: list) -> list:
    findings = []
    for it in (items or [])[:5]:
        t = it.get("@type")
        for ty in (t if isinstance(t, list) else [t]):
            req = JSONLD_REQUIRED.get(ty)
            if req:
                missing = [f for f in req if f not in it]
                if missing:
                    findings.append({"type": ty, "missing": missing})
    return findings


def verify_canonical(canonical: str, base_url: str) -> dict:
    if not canonical:
        return {"checked": False}
    target = urljoin(base_url, canonical)
    try:
        try:
            r = httpx.head(target, headers={"User-Agent": UA}, timeout=12,
                           follow_redirects=True)
            if r.status_code in (405, 501):
                raise httpx.RequestError("head not allowed")
        except httpx.RequestError:
            r = httpx.get(target, headers={"User-Agent": UA}, timeout=12,
                          follow_redirects=True)
        return {"checked": True, "target": target[:300],
                "status": r.status_code,
                "self": target.rstrip("/") == base_url.rstrip("/")}
    except httpx.RequestError:
        return {"checked": True, "target": target[:300], "status": None}


def audit_images(images: list, base_url: str) -> list:
    out = []
    for im in (images or [])[:8]:
        src = im.get("src", "")
        if not src or src.startswith("data:"):
            continue
        entry = {"src": src[:200], "loading": im.get("loading", ""),
                 "has_dimensions": im.get("has_dimensions", False),
                 "bytes": None, "mime": ""}
        try:
            h = httpx.head(urljoin(base_url, src), headers={"User-Agent": UA},
                           timeout=8, follow_redirects=True)
            cl = h.headers.get("content-length", "")
            entry["bytes"] = int(cl) if cl.isdigit() else None
            entry["mime"] = h.headers.get("content-type", "").split(";")[0]
        except (httpx.RequestError, ValueError):
            pass
        out.append(entry)
    return out


def check_soft404(origin: str) -> dict:
    try:
        r = httpx.get(origin.rstrip("/") + "/seo-probe-404-test-page",
                      headers={"User-Agent": UA}, timeout=12, follow_redirects=True)
        return {"checked": True, "soft_404": r.status_code == 200,
                "probe_status": r.status_code}
    except httpx.RequestError:
        return {"checked": False, "soft_404": False}
