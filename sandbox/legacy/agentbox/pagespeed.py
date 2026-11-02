"""PageSpeed Insights: lab + CrUX field data. Free Google API key slot.

Key: GOOGLE_PAGESPEED_KEY (free, Google Cloud Console, no billing).
Without it: status not_connected — never blocks the rest of the audit.
"""

import logging
import os

import httpx

log = logging.getLogger("agentbox-seo.pagespeed")
PSI_URL = "https://www.googleapis.com/pagespeedonline/v5/runPagespeed"
TIMEOUT = 120

METRIC_AUDITS = {
    "first-contentful-paint": "fcp_ms",
    "largest-contentful-paint": "lcp_ms",
    "total-blocking-time": "tbt_ms",
    "cumulative-layout-shift": "cls",
    "interactive": "tti_ms",
    "speed-index": "si_ms",
}


def fetch_pagespeed(url: str, strategy: str = "mobile") -> dict:
    key = os.environ.get("GOOGLE_PAGESPEED_KEY", "")
    if not key:
        return {"status": "not_connected",
                "note": "Free key: Google Cloud Console -> PageSpeed Insights API. "
                        "Set GOOGLE_PAGESPEED_KEY."}
    if strategy not in ("mobile", "desktop"):
        strategy = "mobile"
    try:
        r = httpx.get(PSI_URL, params={
            "url": url, "key": key, "strategy": strategy,
            "category": ["performance", "seo", "accessibility", "best-practices"],
        }, timeout=TIMEOUT)
        if r.status_code != 200:
            return {"status": "error", "http": r.status_code,
                    "body": r.text[:300]}
        data = r.json()
    except (httpx.RequestError, ValueError) as e:
        return {"status": "error", "error": str(e)[:200]}

    lh = data.get("lighthouseResult", {})
    cats = {k: round((v.get("score") or 0) * 100)
            for k, v in lh.get("categories", {}).items()}
    audits = lh.get("audits", {})
    metrics = {}
    for aid, name in METRIC_AUDITS.items():
        a = audits.get(aid, {})
        if isinstance(a.get("numericValue"), (int, float)):
            metrics[name] = round(a["numericValue"], 1 if name == "cls" else 0)
        if a.get("displayValue"):
            metrics[name + "_display"] = a["displayValue"]

    crux = {}
    for src in ("loadingExperience", "originLoadingExperience"):
        block = data.get(src, {}).get("metrics", {})
        if block:
            crux[src] = {m: {"p75": v.get("percentile"),
                             "good_pct": (v.get("distributions") or [{}])[0].get("proportion")}
                         for m, v in block.items()}

    opps = []
    for aid, a in audits.items():
        det = a.get("details") or {}
        if det.get("type") == "opportunity" and (det.get("overallSavingsMs") or 0) > 200:
            opps.append({"id": aid, "title": a.get("title", ""),
                         "savings_ms": round(det["overallSavingsMs"])})
    opps.sort(key=lambda o: -o["savings_ms"])

    return {"status": "ok", "strategy": strategy, "scores": cats,
            "lab_metrics": metrics, "field_data": crux,
            "top_opportunities": opps[:6]}
