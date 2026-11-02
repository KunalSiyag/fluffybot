# GMI AgentBox agent image (NOT the 24/7 dev PC in ../Dockerfile).
# Must: listen on 8080, answer health checks, read MaaS key from env.
FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8080

WORKDIR /app
COPY requirements.txt .
# Minimal shell diagnostics (GMI web shell has no package manager handy).
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl procps iproute2 \
    && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir -r requirements.txt

COPY main.py seo.py jev.py crawl.py pagespeed.py ./

EXPOSE 8080
# Respect $PORT if the platform injects one; default matches the
# AgentBox port mapping (external 443 -> internal 8080).
CMD ["sh", "-c", "uvicorn main:app --host 0.0.0.0 --port ${PORT:-8080}"]
