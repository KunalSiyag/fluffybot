# AgentBox version — SEO analyzer (sibling of the 24/7 dev PC)

This `agentbox/` folder is a **separate, GMI AgentBox-compliant agent**.
The root `../Dockerfile` is your always-on dev PC (SSH, code-server, Tailscale).
This image is a stateless HTTP **SEO audit service** for the marketplace:
Jina Reader + direct HTML fetch -> rule-based technical checks + score ->
MaaS content review -> scored JSON report. A real agent, not an LLM proxy.

Per `docs.gmicloud.ai/agentbox-marketplace/*`:
- listens on `0.0.0.0:8080` (`$PORT` aware), answers `GET /health` fast
- `POST /analyze {url, keywords[]} -> 202 {job_id}`, `GET /jobs/{id}` (async pattern, avoids 504)
- `POST /analyze/quick {url}` sync technical-only audit (no LLM, gateway-safe)
- reads `GMI_MAAS_BASE_URL / GMI_MAAS_API_KEY / GMI_MODELS` from env (GMI injects key, never hardcode)

## 1) Test locally

```bash
cd agentbox
pip install -r requirements.txt
python main.py &
curl -s localhost:8080/health
curl -s -X POST localhost:8080/analyze/quick -H 'Content-Type: application/json' \
  -d '{"url":"https://example.com","keywords":["example"]}'
python example_client.py http://localhost:8080 https://example.com
```

No `TYPESAFE_API_KEY` = mock content mode (technical score real, Jev judgments skipped).
With key: `TYPESAFE_API_KEY=ts-... python main.py` (create one at console.typesafe.ai).

## 2) Build + push

```bash
docker build -t docker.io/YOUR_USER/remote-dev-agent:latest -f agentbox/Dockerfile agentbox
docker push docker.io/YOUR_USER/remote-dev-agent:latest
# private registry: note user + token for Step 2 Enable Credentials
```

## 3) Register (Deploy Wizard, GMI CE Deployment path)

- **Step 1 Basics:** internal project name e.g. `remote-dev-agent`
- **Step 2 Infrastructure:**
  - Registry URL: `registry.hub.docker.com/YOUR_USER/remote-dev-agent:latest`
  - Enable Credentials only if private
  - Compute: `Container — 2 vCPU / 4GB / 10Gi ephemeral + 30Gi data`
  - Region: `IOWA IDC-1`
  - MaaS integration: optional (unused by this agent; content judgments come from Jev)
- **Step 3 Networking:** default `HTTPS/2 443 -> 8080` named `web`. Public IP auto-allocated (no EIP/firewall order like Containers).
- **Step 4 Env:** add `TYPESAFE_API_KEY` as `SECRET` (write-once, AES-256). Optional `TYPESAFE_MODEL` (`jev-latest` default), optional `OPENPAGERANK_KEY` as `SECRET` (free key at openpagerank.com for 0-10 domain rank), optional `GOOGLE_PAGESPEED_KEY` as `SECRET` (free: Google Cloud Console -> PageSpeed Insights API, for lab + CrUX vitals). GMI locks its own MaaS vars separately.

Report sections: `technical_score` + `issues[]` (rules: metadata, headings, images, canonical+verify, redirects, robots/X-Robots, mixed content, image weight/dims, JSON-LD required fields, hreflang, HSTS, JS-gap, soft-404, anchors) | `content_review` (Jev dimensions, intent, flags, recommendations) | `domain` (RDAP age, robots, sitemaps, OpenPageRank) | `keyword_ideas[]` (Autocomplete + Jev opportunity scores) | `crawl` (sitemap sample: dup titles/descs, broken/thin/untitled pages, broken internal links, lastmod freshness) | `pagespeed` (PSI lab + CrUX field + opportunities, needs key) | `offpage.backlinks` (honest `not_connected` until a paid provider key is added — never estimated).

Payload knobs: `url`*, `keywords[]`, `crawl` (default true), `max_pages` (default 12, cap 20), `strategy` (mobile/desktop), `include_jev`, `include_pagespeed`. `/analyze/quick` stays technical-only (fast, keyless).
- **Step 5 Review:** Register, then hit the assigned URL:
  `curl https://<assigned>/health` and a sample `POST /analyze {url}`.

## 4) List on marketplace (My Deployments & Listings -> List an agent)

- Template auto-linked e.g. `tpl_9f3a-...` with Detected badge (CE path)
- Listing Name (public) + internal project stays private
- Type: `Content & Marketing`
- Short desc <=120 chars, e.g. `Full SEO audit with scores and fixes for any URL`
- Full desc: inputs (`url, keywords[]`), outputs (scored JSON report: technical + Jev content judgments), async polling note
- Tags: e.g. `seo, audit, marketing`
- Publish = live in minutes (auto-approved). Unpublish keeps instances running.

## 5) Operate (Integration tab curls)

```bash
TOKEN=<GMI API token from account settings>
TEMPLATE=<Template ID UUID from Integration tab>
SLUG=<deployment slug>
# provision
curl -X POST "https://api.gmi-serving.com/v1/agents/deployments/$SLUG/tasks" \
 -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
 -d '{"idc_name":"us-central-iowa1","instance_type":"gmi.container.intel.x4660.large","template_id":"'"$TEMPLATE"'"}'
# list / poll / terminate: see Register-an-agent > Managing your deployment
```

Billing: per-second active runtime + TypeSafe usage. Stops when instance stops. No listing fee.

## Production checklist (per Handle long-running requests)

- [ ] `/analyze` returns 202 immediately, work in BackgroundTasks
- [ ] `GET /jobs/:id` returns `pending/running/completed/failed`
- [ ] Poll every 3-5s client-side
- [ ] For real prod: persist jobs to Redis/DB (this ships in-memory; restart loses jobs), inject creds as SECRET

## When to use which?

- Daily coding from phone: root `../` Container template (`gmi.container.intel.x4660.large`, EIP+firewall, Tailscale).
- Shareable / billable AI helper for others: this `agentbox/` image via marketplace.
- Throwaway code exec from another app: GMI Sandbox SDK (`client.sandboxes.create(template_id)`), not here.
