"""
LLM-based rich post analysis — sentiment, entities, aspects, intent, claims, narrative tags.
All results are persisted to SQLite via PostAnalysis + PostEntity tables.
"""
import json
import logging
import hashlib
from datetime import datetime, timezone

from ..llm.gpt_config import azure_api_mini
from ..llm.gpt_tools import get_client, parallel_run_gpt, parse_json_string
from ..db.models import get_session, PostAnalysis, PostEntity, RawPost, LLMCache
from .schemas import PostSentimentResult

logger = logging.getLogger(__name__)


SENTIMENT_SYSTEM_PROMPT = """You are an expert social media analyst. Analyze the following post and return a rich JSON object.

{{
  "sentiment_label": "positive" | "negative" | "neutral" | "mixed",
  "sentiment_score": float from -1.0 (most negative) to 1.0 (most positive),
  "language": ISO 639-1 code (e.g. "en", "es", "mixed"),
  "summary": "One concise sentence summarizing the post's main point",
  "intent": "complaint" | "question" | "praise" | "review" | "comparison" | "recommendation" | "discussion" | "announcement" | "other",
  "audience_type": "consumer" | "professional" | "investor" | "employee" | "media" | "other",
  "toxicity_score": float 0.0-1.0 (0=benign, 1=highly toxic),
  "actionability_score": float 0.0-1.0 (how actionable this is for the target company),
  "emotions": [{{"name": "emotion_name", "intensity": 0.0-1.0}}],
  "aspects": [
    {{
      "category": "one of the provided aspect categories",
      "stance": "positive" | "negative" | "neutral",
      "severity": 1-5 (1=minor, 5=critical),
      "confidence": 0.0-1.0,
      "rationale": "brief explanation"
    }}
  ],
  "entities": [
    {{
      "name": "Entity Name",
      "type": "company" | "person" | "product" | "brand" | "org" | "other",
      "sentiment": "positive" | "negative" | "neutral" | "mixed",
      "sentiment_score": -1.0 to 1.0,
      "role": "target" | "competitor" | "comparison" | "mentioned"
    }}
  ],
  "key_claims": [
    {{
      "claim": "A specific statement or claim made in the post",
      "type": "experience" | "comparison" | "opinion" | "fact" | "recommendation",
      "verifiable": true | false
    }}
  ],
  "narrative_tags": ["tag1", "tag2"]
}}

{project_context}
Aspect categories to use: {aspect_categories}

Rules:
- Detect the language of the post.
- Assign an overall sentiment label and score.
- Write a clear one-sentence summary.
- Classify the post's intent (is it a complaint? question? praise? comparison? etc.).
- Identify who wrote it (consumer, professional, investor, employee, media, other).
- Score toxicity (profanity, hostility, harassment) from 0 to 1.
- Score actionability (could the target company act on this feedback?) from 0 to 1.
- Identify emotions expressed (frustration, satisfaction, anger, happiness, confusion, surprise, etc.).
- For each relevant aspect category, provide stance, severity, confidence, and rationale.
- Extract ALL named entities (companies, people, products, brands, organizations). For each, assign sentiment *toward that entity* and its role relative to the target company.
- Extract key factual claims or statements made in the post.
- Assign 1-5 narrative tags that capture the post's themes (e.g. "switching_intent", "poor_customer_experience", "competitor_advantage", "value_for_money", "product_quality", "feature_request").
- Only include aspects/entities/claims that are actually present in the post.
- Return valid JSON only, no other text."""


def _build_project_context(target_company: str = "", target_aliases: list[str] = None,
                           competitors: list[str] = None, competitor_aliases: dict = None,
                           guidance: str = "") -> str:
    """Build a project context block for LLM prompts."""
    lines = []
    if target_company:
        aliases_str = ", ".join(target_aliases) if target_aliases else ""
        lines.append(f"Target company: {target_company}" + (f" (also known as: {aliases_str})" if aliases_str else ""))
    if competitors:
        comp_parts = []
        for c in competitors:
            c_aliases = (competitor_aliases or {}).get(c, [])
            comp_parts.append(c + (f" (a.k.a. {', '.join(c_aliases)})" if c_aliases else ""))
        lines.append(f"Competitors: {'; '.join(comp_parts)}")
    if guidance:
        lines.append(f"Analysis guidance: {guidance}")
    return "\n".join(lines) + "\n" if lines else ""


def build_sentiment_prompt(aspect_categories: list[str], project_context: str = "") -> str:
    cats = ", ".join(aspect_categories) if aspect_categories else "general, customer_service, product, pricing, brand, other"
    return SENTIMENT_SYSTEM_PROMPT.format(aspect_categories=cats, project_context=project_context)


def compute_impact_score(score: int, num_comments: int, sentiment_score: float) -> float:
    """Impact score: engagement * (1 + 2 * negative_intensity)."""
    engagement = score + 0.5 * num_comments
    neg_intensity = max(0.0, -sentiment_score)  # 0 if positive, up to 1.0 if fully negative
    return engagement * (1 + 2 * neg_intensity)


def _cache_key(text: str, model: str, system_prompt: str) -> tuple[str, str]:
    text_hash = hashlib.sha256(text.encode("utf-8")).hexdigest()
    prompt_hash = hashlib.sha256(system_prompt.encode("utf-8")).hexdigest()
    return text_hash, prompt_hash


def analyze_posts(project_id: int, aspect_categories: list[str] = None,
                  project_context: str = "",
                  max_posts: int = None, batch_size: int = 20,
                  analysis_run_id: int = None, allowed_post_ids: set[int] = None):
    """
    Run sentiment analysis on all unanalyzed posts linked to a project.
    Uses LLM cache to avoid re-analyzing identical text.
    """
    session = get_session()
    system_prompt = build_sentiment_prompt(aspect_categories or [], project_context=project_context)

    # For a new run, analyze ALL posts (no skip logic)
    # For legacy calls without run_id, skip already-analyzed posts for this project
    if analysis_run_id:
        from ..db.models import ScrapeJob
        query = (
            session.query(RawPost)
            .join(ScrapeJob, RawPost.scrape_job_id == ScrapeJob.id)
            .filter(ScrapeJob.project_id == project_id)
        )
    else:
        already = session.query(PostAnalysis.raw_post_id).filter(
            PostAnalysis.project_id == project_id
        ).subquery()
        query = session.query(RawPost).filter(
            ~RawPost.id.in_(session.query(already.c.raw_post_id))
        )
    if allowed_post_ids is not None:
        query = query.filter(RawPost.id.in_(allowed_post_ids))
    if max_posts:
        query = query.limit(max_posts)

    posts = query.all()
    if not posts:
        logger.info("No new posts to analyze.")
        return 0

    client = get_client(azure_api_mini)
    model = azure_api_mini["deployment"]

    logger.info(f"Analyzing {len(posts)} posts with LLM ({model})...")
    logger.info(f"  Project context: {project_context[:200]}..." if project_context else "  No project context set.")
    analyzed = 0
    total = len(posts)
    n_batches = (total + batch_size - 1) // batch_size

    # Process in batches
    for i in range(0, len(posts), batch_size):
        batch_num = i // batch_size + 1
        batch = posts[i:i + batch_size]
        messages_list = []
        cache_hits = {}

        logger.info(f"Sentiment batch {batch_num}/{n_batches} — sending {len(batch)} posts to LLM...")

        for post in batch:
            text = f"Title: {post.title}\n\n{post.snippet}"
            th, ph = _cache_key(text, model, system_prompt)

            # Check cache
            cached = session.query(LLMCache).filter_by(
                text_hash=th, model=model, prompt_hash=ph
            ).first()

            if cached:
                cache_hits[post.id] = cached.response_json
                messages_list.append(None)  # Skip in parallel call
            else:
                messages_list.append([
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": text}
                ])

        # Run LLM for non-cached
        results = parallel_run_gpt(
            client=client, model_name=model, messages_list=messages_list,
            response_type="json", max_tokens=1500, max_workers=8
        )

        for post, result in zip(batch, results):
            try:
                if post.id in cache_hits:
                    parsed = json.loads(cache_hits[post.id])
                else:
                    if result is None or (isinstance(result, dict) and "error" in result):
                        logger.warning(f"Skipping post {post.id}: LLM error")
                        continue
                    parsed = parse_json_string(result) if isinstance(result, str) else result

                    # Save to cache
                    text = f"Title: {post.title}\n\n{post.snippet}"
                    th, ph = _cache_key(text, model, system_prompt)
                    cache_entry = LLMCache(
                        text_hash=th, model=model, prompt_hash=ph,
                        response_json=json.dumps(parsed, ensure_ascii=False)
                    )
                    session.add(cache_entry)

                sentiment = PostSentimentResult(**parsed)
                impact = compute_impact_score(post.score, post.num_comments, sentiment.sentiment_score)

                analysis = PostAnalysis(
                    raw_post_id=post.id,
                    project_id=project_id,
                    analysis_run_id=analysis_run_id,
                    sentiment_label=sentiment.sentiment_label,
                    sentiment_score=sentiment.sentiment_score,
                    language=sentiment.language,
                    summary=sentiment.summary,
                    intent=sentiment.intent,
                    audience_type=sentiment.audience_type,
                    toxicity_score=sentiment.toxicity_score,
                    actionability_score=sentiment.actionability_score,
                    emotions_json=json.dumps([e.model_dump() for e in sentiment.emotions]),
                    aspects_json=json.dumps([a.model_dump() for a in sentiment.aspects]),
                    entities_json=json.dumps([e.model_dump() for e in sentiment.entities]),
                    key_claims_json=json.dumps([c.model_dump() for c in sentiment.key_claims]),
                    narrative_tags_json=json.dumps(sentiment.narrative_tags),
                    impact_score=impact,
                )
                session.add(analysis)

                # Persist entities to PostEntity table for efficient querying
                for ent in sentiment.entities:
                    session.add(PostEntity(
                        raw_post_id=post.id,
                        project_id=project_id,
                        analysis_run_id=analysis_run_id,
                        entity_name=ent.name,
                        entity_type=ent.type,
                        sentiment_toward=ent.sentiment,
                        sentiment_score=ent.sentiment_score,
                        role=ent.role,
                    ))

                analyzed += 1

            except Exception as e:
                logger.warning(f"Failed to process post {post.id}: {e}")
                continue

        session.commit()
        pct = analyzed * 100 // total if total else 0
        logger.info(f"  Sentiment progress: {analyzed}/{total} ({pct}%) — batch {batch_num}/{n_batches} done")

    session.close()
    logger.info(f"Analysis complete: {analyzed} posts analyzed.")
    return analyzed
