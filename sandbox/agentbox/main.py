"""
GMI AgentBox-compatible agent: SEO analyzer (Jina Reader + MaaS).

Compliant with docs.gmicloud.ai/agentbox-marketplace/register-an-agent:
- HTTP on 0.0.0.0:8080 ($PORT override), fast unauthenticated health probes
- Async pattern per handle-long-running-requests: POST /analyze -> 202,
  GET /jobs/{id} (fetch + parse + LLM can exceed gateway timeout)
- MaaS from env (GMI injects key at runtime, never hardcoded)

Pipeline per audit: Jina Reader markdown + direct HTML -> rule-based
technical checks + score -> Jev (TypeSafe System One) content judgments ->
code-composed scored report. Typed decisions, no prompt-and-parse.
"""

import json
import os
import time
import uuid
import logging
from typing import Any, Dict, Optional

from fastapi import FastAPI, BackgroundTasks
from fastapi.responses import JSONResponse

import seo
import jev
import crawl
import pagespeed

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("agentbox-seo")

app = FastAPI(title="seo-analyzer-agent", version="0.3.0")

# In-memory store. Replace with Redis/DB in production (see README).
jobs: Dict[str, Dict[str, Any]] = {}


def build_report(url: str, payload: dict) -> dict:
    keywords = payload.get("keywords", []) or []
    rep = seo.analyze_url(url, keywords)
    review = jev.judge(rep, keywords) if bool(payload.get("include_jev", True)) else {
        "engine": "skipped", "content_score": None,
        "summary": "skipped (include_jev=false)", "dimensions": {},
        "recommendations": []}
    cs = review.get("content_score")
    base = rep["technical_score"] if not isinstance(cs, (int, float)) else cs
    overall = round((rep["technical_score"] + base) / 2, 1)
    host = rep["final_url"].split("/")[2] if "://" in rep["final_url"] else ""
    apex = host[4:] if host.startswith("www.") else host  # RDAP on apex domain
    domain = seo.domain_signals(apex or host, rep["final_url"])
    origin = "/".join(rep["final_url"].split("/")[:3])
    crawl_res: dict = {"status": "skipped"}
    if bool(payload.get("crawl", True)):
        try:
            mp = max(1, min(int(payload.get("max_pages", 12)), 20))
            sm_urls = [s["url"] for s in domain.get("sitemaps", [])
                       if s.get("reachable")]
            crawl_res = {"status": "ok", **crawl.crawl_site(
                origin, host, rep.get("_html", ""), sm_urls, max_pages=mp)}
        except Exception as e:  # noqa: BLE001 - crawl never kills the audit
            log.exception("crawl failed")
            crawl_res = {"status": "error", "error": str(e)[:200]}
    psi: dict = {"status": "skipped"}
    if bool(payload.get("include_pagespeed", True)):
        psi = pagespeed.fetch_pagespeed(rep["final_url"],
                                        str(payload.get("strategy", "mobile")))
    rep.update({"content_review": review, "overall_score": overall,
                "jev_configured": jev.configured(),
                "domain": domain,
                "keyword_ideas": jev.score_opportunities(
                    rep, seo.keyword_ideas(keywords, rep["title"]["text"])),
                "offpage": {
                    "backlinks": {"status": "not_connected",
                                  "note": (" referring-domain counts need a paid data "
                                           "provider (Ahrefs/Moz/Majestic). Never estimated.")},
                    "authority_proxy": domain.get("openpagerank", {}),
                },
                "crawl": crawl_res, "pagespeed": psi})
    rep.pop("_markdown", None)
    rep.pop("_text_sample", None)
    rep.pop("_html", None)
    return rep


async def run_seo(job_id: str, payload: Dict[str, Any]):
    jobs[job_id] = {"status": "running", "created_at": time.time()}
    try:
        url = str(payload.get("url", "")).strip()
        if not url:
            raise ValueError("payload needs 'url' string")
        report = build_report(url, payload)
        jobs[job_id] = {"status": "completed", "result": report,
                        "created_at": jobs[job_id].get("created_at")}
    except Exception as e:  # noqa: BLE001 - surface to poller
        log.exception("job %s failed", job_id)
        jobs[job_id] = {"status": "failed", "error": str(e)}


@app.get("/")
def root():
    return {
        "name": "seo-analyzer-agent",
        "docs": "GMI AgentBox marketplace agent (Content & Marketing)",
        "health": "/health",
        "analyze": "POST /analyze {url, keywords[]} -> 202 {job_id}",
        "quick": "POST /analyze/quick {url} -> sync technical report (no LLM)",
        "poll": "GET /jobs/{job_id}",
        "jev_configured": jev.configured(),
        "jev_model": jev.JEV_MODEL,
    }


@app.get("/health")
@app.get("/healthz")
@app.get("/readyz")
@app.get("/livez")
def health():
    # Must be fast + unauthenticated for GMI health checks.
    return {"status": "ok"}


@app.post("/analyze", status_code=202)
@app.post("/run", status_code=202)
async def start_analysis(payload: Dict[str, Any], background_tasks: BackgroundTasks):
    """Async entrypoint. Always 202 immediately, work runs in background."""
    if not str(payload.get("url", "")).strip():
        return JSONResponse(status_code=400, content={"error": "need 'url' string"})
    job_id = str(uuid.uuid4())
    jobs[job_id] = {"status": "pending", "created_at": time.time()}
    background_tasks.add_task(run_seo, job_id, payload)
    return {"job_id": job_id}


@app.post("/analyze/quick")
def quick(payload: Dict[str, Any]):
    """Sync technical-only audit (no LLM): gateway-safe."""
    url = str(payload.get("url", "")).strip()
    if not url:
        return JSONResponse(status_code=400, content={"error": "need 'url' string"})
    try:
        rep = seo.analyze_url(url, payload.get("keywords", []) or [])
        rep.pop("_markdown", None)
        rep.pop("_text_sample", None)
        return rep
    except Exception as e:  # noqa: BLE001
        log.exception("quick analysis failed")
        return JSONResponse(status_code=502, content={"error": str(e)})


@app.get("/jobs/{job_id}")
def get_job(job_id: str):
    job = jobs.get(job_id)
    if not job:
        return JSONResponse(status_code=404, content={"error": "Job not found"})
    return {"job_id": job_id, **job}


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("PORT", "8080"))
    uvicorn.run(app, host="0.0.0.0", port=port)
