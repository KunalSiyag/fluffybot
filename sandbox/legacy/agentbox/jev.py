"""Jev content judgments for the SEO analyzer (TypeSafe System One).

Skill-following notes (typesafe-ai):
- One system_one call, independent questions over the same state in parallel.
- Code owns the workflow: Jev supplies typed judgments; weights, thresholds,
  recommendations and summary are composed here, not generated.
- Score levels describe concrete situations; Choice has an explicit no-match
  ('unclear'); Noul near 0.5 is treated as uncertainty, not a medium signal.
"""

import logging
import os

log = logging.getLogger("agentbox-seo.jev")

try:
    from typesafe_sdk import Choice, Noul, Score, TypeSafeClient
except ImportError:  # typesafe-sdk optional for mock mode
    Choice = Noul = Score = TypeSafeClient = None  # type: ignore

JEV_MODEL = os.environ.get("TYPESAFE_MODEL", "jev-latest")
LOW_CONF = 0.5


def configured() -> bool:
    return bool(os.environ.get("TYPESAFE_API_KEY")) and TypeSafeClient is not None


def _questions(keywords: list) -> dict:
    kw = ", ".join(keywords) if keywords else "none stated"
    return {
        "content_depth": Score(
            instructions="How deeply does the page content satisfy its apparent search intent?",
            criteria=[
                "Doorway-thin: under ~200 words of generic filler, no specifics or evidence",
                "Basic overview: a few hundred words covering the topic only superficially",
                "Solid coverage: main subtopics addressed with some detail",
                "Comprehensive: subtopics covered in depth with specifics, examples or data",
                "Definitive resource: exhaustive and original, clearly best-in-class for the query",
            ],
        ),
        "keyword_fit": Score(
            instructions=f"How well does the content serve these target keywords: {kw}?",
            criteria=[
                "Keywords absent, or stuffed so densely the text reads unnaturally",
                "Keywords appear but rarely and not in prominent positions",
                "Keywords present in body with partial title/heading coverage",
                "Keywords covered in title, headings and body with minor gaps",
                "Keywords woven naturally into title, headings and body throughout",
            ],
        ),
        "readability": Score(
            instructions="How readable and scannable is the page structure?",
            criteria=[
                "Wall of text with no headings, lists or formatting",
                "Some structure but long unbroken blocks dominate",
                "Headings exist with mostly digestible sections",
                "Clear hierarchy with lists, short paragraphs and scannable layout",
                "Exemplary structure: guides the eye effortlessly through the argument",
            ],
        ),
        "trustworthiness": Score(
            instructions="How strong are the expertise and trust signals (authorship, sourcing, verifiability)?",
            criteria=[
                "Anonymous content with no credentials, sources or verifiable claims",
                "Vague authority claims without evidence or attribution",
                "Some sourcing or authorship but thin or unverifiable",
                "Named authors or cited sources supporting most claims",
                "Recognized experts, citations and verifiable credentials throughout",
            ],
        ),
        "search_intent": Choice(
            instructions="What search intent does this page primarily serve?",
            criteria={"informational": None, "commercial_investigation": None,
                      "transactional": None, "navigational": None, "unclear": None},
        ),
        "is_thin": Noul(
            instructions="Is this page too thin to satisfy its apparent search intent?"),
        "is_spammy": Noul(
            instructions="Does this page look like spam, a doorway page, or manipulative content?"),
    }


def _norm(score: float, levels: int = 5) -> float:
    return max(0.0, min(1.0, score / (levels - 1)))


DIM_ACTIONS = {
    "content_depth": "Expand coverage: address each subtopic competitors cover, with specifics and examples.",
    "keyword_fit": "Rework title, H1/H2s and intro to cover target keywords naturally.",
    "readability": "Restructure with descriptive H2s, short paragraphs and lists.",
    "trustworthiness": "Add named authorship, cite sources, show verifiable credentials.",
}


def judge(report: dict, keywords: list) -> dict:
    """Run Jev judgments; mock when keyless. Returns content_review dict."""
    dims = ["content_depth", "keyword_fit", "readability", "trustworthiness"]
    if not configured():
        return {"engine": "mock", "content_score": None,
                "summary": "mock mode: no TYPESAFE_API_KEY",
                "dimensions": {}, "recommendations": [],
                "note": "technical_score is real; content judgments need a TypeSafe key"}
    state = {
        "page": {
            "url": report["final_url"], "title": report["title"],
            "meta_description": report["meta_description"],
            "headings": report["headings"], "word_count": report["word_count"],
            "keywords": keywords, "text_sample": report["_text_sample"][:4000],
            "technical_issue_codes": [i["code"] for i in report["issues"]],
        }
    }
    with TypeSafeClient(model=JEV_MODEL) as client:
        res = client.system_one(state, _questions(keywords))

    dimensions, vals, uncertain = {}, [], []
    for name in dims:
        a = res.scores[name]
        v = _norm(a.score)
        dimensions[name] = {"score_100": round(v * 100, 1),
                            "confidence": round(a.confidence, 3)}
        vals.append(v)
        if a.confidence < LOW_CONF:
            uncertain.append(name)
    content_score = round(sum(vals) / len(vals) * 100, 1)

    intent = res.choices["search_intent"]
    thin_p, spam_p = res.nouls["is_thin"].noul, res.nouls["is_spammy"].noul

    recs = []
    if spam_p > 0.7:
        recs.append({"priority": "high", "area": "spam_signals",
                     "action": "Page shows spam/doorway signals; rewrite as genuine helpful content."})
    if thin_p > 0.7:
        recs.append({"priority": "high", "area": "thin_content",
                     "action": "Expand past ~800 words covering the intent's subtopics."})
    for name in dims:
        v = dimensions[name]["score_100"] / 100
        if v < 0.5:
            recs.append({"priority": "high", "area": name,
                         "action": DIM_ACTIONS[name]})
        elif v < 0.75:
            recs.append({"priority": "medium", "area": name,
                         "action": DIM_ACTIONS[name]})
    if intent.choice == "unclear" or intent.confidence < LOW_CONF:
        recs.append({"priority": "low", "area": "intent",
                     "action": "Sharpen the page to one clear intent (informational vs commercial vs transactional)."})
    order = {"high": 0, "medium": 1, "low": 2}
    recs.sort(key=lambda r: order[r["priority"]])

    top = recs[0]["action"] if recs else "No content fixes beyond technical issues."
    return {
        "engine": f"jev:{res.model}",
        "content_score": content_score,
        "summary": (f"Content {content_score}/100 across depth, keyword fit, readability, "
                    f"trust (intent: {intent.choice}). Top fix: {top}"),
        "dimensions": dimensions,
        "intent": {"value": intent.choice, "confidence": round(intent.confidence, 3),
                   "probabilities": {k: round(v, 3) for k, v in intent.probabilities.items()}},
        "flags": {"is_thin_p": round(thin_p, 3), "is_spammy_p": round(spam_p, 3)},
        "uncertain_dimensions": uncertain,
        "recommendations": recs[:8],
        "usage": {"input_tokens": res.usage.input_tokens,
                  "output_tokens": res.usage.output_tokens},
    }


def score_opportunities(report: dict, ideas: list) -> list:
    """One system_one call: Score each keyword idea's opportunity for this page.

    Parallel-questions pattern: N independent Scores, code sorts and gates.
    Mock (keyless): ideas returned unscored.
    """
    if not ideas:
        return []
    if not configured():
        return [{"keyword": k, "opportunity_100": None,
                 "note": "mock: needs TYPESAFE_API_KEY"} for k in ideas]
    state = {"page": {
        "url": report["final_url"], "title": report["title"],
        "intent": report.get("content_review", {}).get("intent", {}).get("value"),
        "word_count": report["word_count"],
        "text_sample": report["_text_sample"][:2000]}}
    questions = {}
    for i, kw in enumerate(ideas[:12]):
        questions[f"opp_{i}"] = Score(
            instructions=(f"If this page targeted the keyword '{kw}', how big is "
                          "the ranking opportunity given the page's current content?"),
            criteria=[
                f"No fit: '{kw}' is off-topic for this page",
                f"Weak fit: '{kw}' is tangential, winning it needs a new page",
                f"Moderate fit: page touches '{kw}' but needs a dedicated section",
                f"Strong fit: small content additions could win '{kw}'",
                f"Immediate win: page nearly satisfies '{kw}' already",
            ],
        )
    with TypeSafeClient(model=JEV_MODEL) as client:
        res = client.system_one(state, questions)
    out = []
    for i, kw in enumerate(ideas[:12]):
        a = res.scores[f"opp_{i}"]
        out.append({"keyword": kw,
                    "opportunity_100": round(max(0.0, min(1.0, a.score / 4)) * 100, 1),
                    "confidence": round(a.confidence, 3)})
    out.sort(key=lambda x: (x["opportunity_100"] is None, -(x["opportunity_100"] or 0)))
    return out
