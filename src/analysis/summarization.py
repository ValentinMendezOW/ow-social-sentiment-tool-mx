"""
Hierarchical summarization engine.
Thread → Category → Overall (weighted by thread count).
Uses GPT-4.1 for high-level synthesis, GPT-4.1-mini for thread-level.
Summaries stored as JSON files under data/summaries/{project_id}/.
"""
import json
import logging
import os
from collections import defaultdict
from pathlib import Path

from ..db.models import get_session, RawPost, PostTopic, Topic, PostAnalysis
from ..db.store import DATA_DIR
from ..llm.gpt_config import azure_api, azure_api_mini
from ..llm.gpt_tools import get_client, run_gpt, parallel_run_gpt, parse_json_string

logger = logging.getLogger(__name__)

SUMMARIES_DIR = DATA_DIR / "summaries"


def _summaries_base(project_id: int, analysis_run_id: int = None) -> Path:
    """Return the base path for summaries, scoped to run if provided."""
    if analysis_run_id:
        return SUMMARIES_DIR / str(project_id) / f"run_{analysis_run_id}"
    return SUMMARIES_DIR / str(project_id)


def _ensure_dir(path: Path):
    path.mkdir(parents=True, exist_ok=True)


# -------------------------------------------------------
# Thread-level summarization
# -------------------------------------------------------

THREAD_PROMPT = """You are a research analyst summarizing an online discussion thread.
{project_context}Given the post title, body, AI-extracted analysis data (if available), and top comments, produce a structured JSON summary:
{{
  "main_takeaways": ["key insight 1", "key insight 2", ...],
  "debated_points": [{{"point": "...", "sides": ["view A", "view B"]}}],
  "specifics": ["specific detail, number, or recommendation mentioned"],
  "notable_quotes": ["direct quote worth preserving"],
  "overall_tone": "positive|negative|neutral|mixed"
}}
Be concise. Max 5 items per list. Focus on substance, not fluff.
Leverage the pre-extracted analysis data (entities, claims, narrative tags) to inform your summary."""


def summarize_threads(project_id: int, max_threads: int = None, batch_size: int = 10,
                      project_context: str = "", analysis_run_id: int = None,
                      allowed_post_ids: set[int] = None) -> int:
    """Summarize individual threads. Stores results per-thread."""
    session = get_session()
    from ..db.models import ScrapeJob
    query = (
        session.query(RawPost)
        .join(ScrapeJob, RawPost.scrape_job_id == ScrapeJob.id)
        .filter(ScrapeJob.project_id == project_id)
        .order_by(RawPost.id)
    )
    if allowed_post_ids is not None:
        query = query.filter(RawPost.id.in_(allowed_post_ids))
    posts = query.all()

    # Build analysis lookup for enrichment — scope to run if available
    analysis_map = {}
    q = session.query(PostAnalysis).filter(PostAnalysis.project_id == project_id)
    if analysis_run_id:
        q = q.filter(PostAnalysis.analysis_run_id == analysis_run_id)
    for pa in q.all():
        analysis_map[pa.raw_post_id] = pa
    session.close()

    if max_threads:
        posts = posts[:max_threads]
    if not posts:
        return 0

    out_dir = _summaries_base(project_id, analysis_run_id) / "threads"
    _ensure_dir(out_dir)

    # Skip already-summarized
    existing = {f.stem for f in out_dir.glob("*.json")}
    posts = [p for p in posts if str(p.id) not in existing]

    if not posts:
        logger.info("All threads already summarized.")
        return 0

    client = get_client(azure_api_mini)
    model = azure_api_mini["deployment"]

    thread_prompt = THREAD_PROMPT.format(project_context=project_context + "\n" if project_context else "")

    total = len(posts)
    n_batches = (total + batch_size - 1) // batch_size
    logger.info(f"Summarizing {total} threads with LLM ({model})...")

    summarized = 0
    for i in range(0, len(posts), batch_size):
        batch_num = i // batch_size + 1
        batch = posts[i:i + batch_size]
        logger.info(f"  Thread summary batch {batch_num}/{n_batches}...")
        messages_list = []
        for p in batch:
            content = f"Title: {p.title}\n\nBody:\n{p.snippet[:3000]}"
            # Enrich with pre-extracted analysis data if available
            pa = analysis_map.get(p.id)
            if pa:
                if pa.summary:
                    content += f"\n\n--- AI Summary ---\n{pa.summary}"
                if pa.sentiment_label:
                    content += f"\nSentiment: {pa.sentiment_label} (score: {pa.sentiment_score})"
                if pa.intent:
                    content += f"\nIntent: {pa.intent}"
                if pa.entities_json and pa.entities_json != "[]":
                    content += f"\nEntities: {pa.entities_json}"
                if pa.key_claims_json and pa.key_claims_json != "[]":
                    content += f"\nKey Claims: {pa.key_claims_json}"
                if pa.narrative_tags_json and pa.narrative_tags_json != "[]":
                    content += f"\nNarrative Tags: {pa.narrative_tags_json}"
            messages_list.append([
                {"role": "system", "content": thread_prompt},
                {"role": "user", "content": content},
            ])

        results = parallel_run_gpt(
            client=client, model_name=model, messages_list=messages_list,
            response_type="json", max_tokens=800, max_workers=8,
        )

        for post, result in zip(batch, results):
            try:
                parsed = parse_json_string(result, client, model) if isinstance(result, str) else result
                if not isinstance(parsed, dict):
                    parsed = {"main_takeaways": [str(result)[:200]]}

                parsed["post_id"] = post.id
                parsed["title"] = post.title

                with open(out_dir / f"{post.id}.json", "w", encoding="utf-8") as f:
                    json.dump(parsed, f, indent=2, ensure_ascii=False)
                summarized += 1
            except Exception as e:
                logger.warning(f"Thread summary failed for post {post.id}: {e}")

    logger.info(f"Summarized {summarized} threads.")
    return summarized


# -------------------------------------------------------
# Category-level synthesis
# -------------------------------------------------------

CATEGORY_PROMPT = """You are synthesizing multiple thread summaries that belong to the category "{category}".
Combine the following thread summaries into a single cohesive category overview.
You must respond with valid json only.
Return JSON:
{{
  "category": "{category}",
  "thread_count": {thread_count},
  "key_themes": ["theme 1", "theme 2", ...],
  "consensus_points": ["point most people agree on", ...],
  "debated_points": [{{"point": "...", "sides": ["view A", "view B"]}}],
  "actionable_insights": ["specific recommendation or takeaway"],
  "notable_quotes": ["best quote from the threads"],
  "top_entities": ["most frequently mentioned entities across threads"],
  "key_claims_summary": ["most significant claims extracted across threads"]
}}
Max 5 items per list. Be analytical and concise."""


def summarize_categories(project_id: int, analysis_run_id: int = None) -> int:
    """Aggregate thread summaries by topic category."""
    session = get_session()
    topics = session.query(Topic).filter_by(project_id=project_id).all()
    topic_map = {t.id: t.name for t in topics}

    # Get post-topic assignments, scoped to run
    q = session.query(PostTopic).filter(PostTopic.topic_id.in_([t.id for t in topics]))
    if analysis_run_id:
        q = q.filter(PostTopic.analysis_run_id == analysis_run_id)
    pt_rows = q.all()
    session.close()

    # Group post IDs by category
    cat_posts = defaultdict(list)
    for pt in pt_rows:
        cat_name = topic_map.get(pt.topic_id, "Other")
        cat_posts[cat_name].append(pt.raw_post_id)

    # Load thread summaries
    base = _summaries_base(project_id, analysis_run_id)
    threads_dir = base / "threads"
    if not threads_dir.exists():
        logger.warning("No thread summaries found. Run summarize_threads first.")
        return 0

    out_dir = base / "categories"
    _ensure_dir(out_dir)

    client = get_client(azure_api)
    model = azure_api["deployment"]

    total_cats = len(cat_posts)
    logger.info(f"Synthesizing {total_cats} categories with LLM ({model})...")

    synthesized = 0
    for cat_name, post_ids in cat_posts.items():
        logger.info(f"  Category: {cat_name} ({len(post_ids)} threads)...")
        # Load thread summaries for this category
        thread_summaries = []
        for pid in post_ids:
            path = threads_dir / f"{pid}.json"
            if path.exists():
                with open(path, "r", encoding="utf-8") as f:
                    thread_summaries.append(json.load(f))

        if not thread_summaries:
            continue

        # Build input text
        summaries_text = "\n\n---\n\n".join(
            f"Thread: {ts.get('title', 'Untitled')}\n"
            f"Takeaways: {', '.join(ts.get('main_takeaways', []))}\n"
            f"Debated: {json.dumps(ts.get('debated_points', []))}\n"
            f"Specifics: {', '.join(ts.get('specifics', []))}"
            for ts in thread_summaries
        )

        prompt = CATEGORY_PROMPT.format(
            category=cat_name, thread_count=len(thread_summaries)
        )

        result = run_gpt(
            client=client, model_name=model,
            messages=[
                {"role": "system", "content": prompt},
                {"role": "user", "content": summaries_text[:6000]},
            ],
            response_type="json", max_tokens=1000,
        )

        try:
            parsed = parse_json_string(result, client, model) if isinstance(result, str) else result
            if not isinstance(parsed, dict):
                parsed = {"category": cat_name, "error": str(result)[:200]}

            parsed["category"] = cat_name
            parsed["thread_count"] = len(thread_summaries)
            parsed["weight"] = len(thread_summaries)

            safe_name = cat_name.replace(" ", "_").replace("&", "and").replace("/", "_")
            with open(out_dir / f"{safe_name}.json", "w", encoding="utf-8") as f:
                json.dump(parsed, f, indent=2, ensure_ascii=False)
            synthesized += 1
        except Exception as e:
            logger.warning(f"Category synthesis failed for {cat_name}: {e}")

    logger.info(f"Synthesized {synthesized} categories.")
    return synthesized


# -------------------------------------------------------
# Overall synthesis (weighted)
# -------------------------------------------------------

OVERALL_PROMPT = """You are producing a final executive summary from multiple category summaries.
{project_context}Each category is weighted by thread count. You must respond with valid json only.
Synthesize everything into:
{{
  "overall_themes": ["top 5 themes across all categories"],
  "ranked_topics": [{{"topic": "name", "weight": N, "summary": "one sentence"}}],
  "cross_cutting_debates": [{{"point": "...", "sides": ["view A", "view B"]}}],
  "key_recommendations": ["actionable recommendation"],
  "overall_sentiment": "The general tone across all discussions"
}}
Max 5 items per list. Rank topics by weight (thread count). Be executive-level concise."""


def summarize_overall(project_id: int, project_context: str = "", analysis_run_id: int = None) -> dict:
    """Produce final weighted synthesis from category summaries."""
    base = _summaries_base(project_id, analysis_run_id)
    cat_dir = base / "categories"
    if not cat_dir.exists():
        logger.warning("No category summaries found. Run summarize_categories first.")
        return {}

    # Load all category summaries
    cat_summaries = []
    for f in sorted(cat_dir.glob("*.json")):
        with open(f, "r", encoding="utf-8") as fh:
            cat_summaries.append(json.load(fh))

    if not cat_summaries:
        return {}

    logger.info(f"Generating overall executive summary from {len(cat_summaries)} categories...")

    # Sort by weight
    cat_summaries.sort(key=lambda x: x.get("weight", 0), reverse=True)

    # Build input
    input_text = "\n\n---\n\n".join(
        f"Category: {cs.get('category', 'Unknown')} (weight: {cs.get('thread_count', 0)} threads)\n"
        f"Themes: {', '.join(cs.get('key_themes', []))}\n"
        f"Consensus: {', '.join(cs.get('consensus_points', []))}\n"
        f"Debates: {json.dumps(cs.get('debated_points', []))}\n"
        f"Insights: {', '.join(cs.get('actionable_insights', []))}"
        for cs in cat_summaries
    )

    client = get_client(azure_api)
    model = azure_api["deployment"]

    overall_prompt = OVERALL_PROMPT.format(project_context=project_context + "\n" if project_context else "")

    result = run_gpt(
        client=client, model_name=model,
        messages=[
            {"role": "system", "content": overall_prompt},
            {"role": "user", "content": input_text[:8000]},
        ],
        response_type="json", max_tokens=1500,
    )

    try:
        parsed = parse_json_string(result, client, model) if isinstance(result, str) else result
        if not isinstance(parsed, dict):
            parsed = {"error": str(result)[:200]}
    except Exception:
        parsed = {"error": "Failed to parse overall summary"}

    out_dir = _summaries_base(project_id, analysis_run_id)
    _ensure_dir(out_dir)
    with open(out_dir / "overall.json", "w", encoding="utf-8") as f:
        json.dump(parsed, f, indent=2, ensure_ascii=False)

    logger.info("Overall synthesis complete.")
    return parsed


# -------------------------------------------------------
# Public API: run full pipeline
# -------------------------------------------------------

def run_full_summarization(project_id: int, max_threads: int = None,
                           project_context: str = "", analysis_run_id: int = None,
                           allowed_post_ids: set[int] = None) -> dict:
    """Run the complete 3-level summarization: threads → categories → overall."""
    logger.info(f"Starting full summarization for project {project_id} (run {analysis_run_id})...")

    n_threads = summarize_threads(project_id, max_threads=max_threads,
                                  project_context=project_context, analysis_run_id=analysis_run_id,
                                  allowed_post_ids=allowed_post_ids)
    logger.info(f"Thread summaries: {n_threads}")

    n_cats = summarize_categories(project_id, analysis_run_id=analysis_run_id)
    logger.info(f"Category summaries: {n_cats}")

    overall = summarize_overall(project_id, project_context=project_context, analysis_run_id=analysis_run_id)
    logger.info(f"Overall synthesis keys: {list(overall.keys())}")

    return overall


def get_summaries(project_id: int, analysis_run_id: int = None) -> dict:
    """Load saved summaries for reading (API use)."""
    base = _summaries_base(project_id, analysis_run_id)

    result = {"threads": [], "categories": [], "overall": None}

    # Overall
    overall_path = base / "overall.json"
    if overall_path.exists():
        with open(overall_path, "r", encoding="utf-8") as f:
            result["overall"] = json.load(f)

    # Categories
    cat_dir = base / "categories"
    if cat_dir.exists():
        for fp in sorted(cat_dir.glob("*.json")):
            with open(fp, "r", encoding="utf-8") as f:
                result["categories"].append(json.load(f))

    # Thread count (don't load all for perf)
    threads_dir = base / "threads"
    if threads_dir.exists():
        result["thread_count"] = len(list(threads_dir.glob("*.json")))

    return result
