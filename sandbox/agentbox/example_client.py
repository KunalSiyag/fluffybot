"""SEO audit client: submit -> poll -> print scores + top issues."""
import sys
import time
import requests

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8080"
URL = sys.argv[2] if len(sys.argv) > 2 else "https://example.com"

r = requests.post(f"{BASE}/analyze", json={"url": URL, "keywords": []}, timeout=15)
r.raise_for_status()
jid = r.json()["job_id"]
print(f"job: {jid}")

for _ in range(40):
    j = requests.get(f"{BASE}/jobs/{jid}", timeout=15).json()
    if j["status"] == "completed":
        rep = j["result"]
        print(f"overall={rep['overall_score']} technical={rep['technical_score']}")
        for i in rep["issues"][:10]:
            print(f"[{i['severity']}] {i['code']}: {i['message']}")
        print("summary:", rep["content_review"].get("summary"))
        break
    if j["status"] == "failed":
        print("error:", j.get("error"))
        sys.exit(1)
    print("...", j["status"])
    time.sleep(4)
