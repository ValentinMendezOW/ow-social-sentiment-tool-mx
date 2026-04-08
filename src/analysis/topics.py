"""
Topic tagging system — supports both rule-based (CSV with AND/OR/NEAR) and LLM-discovered taxonomy.
"""
import re
import json
import logging
from ..db.models import get_session, Topic, PostTopic, RawPost
from ..llm.gpt_config import azure_api, azure_api_mini
from ..llm.gpt_tools import get_client, run_gpt, parallel_run_gpt, parse_json_string

logger = logging.getLogger(__name__)


# -------------------------------------------------------
# Rule-based topic matching (AND/OR/NEAR operators)
# -------------------------------------------------------

def _tokenize_rule(rule: str) -> list[str]:
    """Tokenize a topic rule expression into tokens."""
    return re.findall(r'"[^"]*"|\(|\)|AND|OR|NEAR/\d+|\S+', rule, re.IGNORECASE)


def _eval_rule(text: str, rule: str) -> bool:
    """
    Evaluate a topic rule against text.
    Supports: "keyword", AND, OR, NEAR/N, parentheses.
    """
    text_lower = text.lower()

    # Simple fast path for single keyword
    rule = rule.strip()
    if rule.startswith('"') and rule.endswith('"') and ' ' not in rule[1:-1]:
        return rule[1:-1].lower() in text_lower

    tokens = _tokenize_rule(rule)
    if not tokens:
        return False

    # Convert to a boolean expression we can evaluate
    # Replace keywords with True/False, AND/OR stay, NEAR/N checks proximity
    try:
        return _eval_tokens(text_lower, tokens, 0)[0]
    except Exception:
        # Fallback: simple keyword containment
        keywords = re.findall(r'"([^"]*)"', rule)
        return all(kw.lower() in text_lower for kw in keywords)


def _eval_tokens(text: str, tokens: list[str], pos: int, last_keyword: str = "") -> tuple[bool, int, str]:
    """Recursive rule evaluator. Returns (result, pos, last_keyword)."""
    if pos >= len(tokens):
        return False, pos, last_keyword

    # Parse first term
    result, pos, last_keyword = _eval_term(text, tokens, pos, last_keyword)

    while pos < len(tokens):
        token_upper = tokens[pos].upper()
        if token_upper == "AND":
            pos += 1
            right, pos, last_keyword = _eval_term(text, tokens, pos, last_keyword)
            result = result and right
        elif token_upper == "OR":
            pos += 1
            right, pos, last_keyword = _eval_term(text, tokens, pos, last_keyword)
            result = result or right
        elif token_upper.startswith("NEAR/"):
            distance = int(token_upper.split("/")[1])
            pos += 1
            right_word, pos = _get_keyword(tokens, pos)
            # Check NEAR: previous keyword within N words of right_word
            result = result and _check_near(text, last_keyword, right_word, distance)
        else:
            break

    return result, pos, last_keyword


def _eval_term(text: str, tokens: list[str], pos: int, last_keyword: str = "") -> tuple[bool, int, str]:
    if pos >= len(tokens):
        return False, pos, last_keyword

    token = tokens[pos]
    if token == "(":
        pos += 1
        result, pos, last_keyword = _eval_tokens(text, tokens, pos, last_keyword)
        if pos < len(tokens) and tokens[pos] == ")":
            pos += 1
        return result, pos, last_keyword
    elif token.startswith('"') and token.endswith('"'):
        keyword = token[1:-1].lower()
        return keyword in text, pos + 1, keyword
    else:
        keyword = token.lower()
        return keyword in text, pos + 1, keyword


def _get_keyword(tokens: list[str], pos: int) -> tuple[str, int]:
    if pos >= len(tokens):
        return "", pos
    token = tokens[pos]
    if token.startswith('"') and token.endswith('"'):
        return token[1:-1].lower(), pos + 1
    return token.lower(), pos + 1


def _check_near(text: str, word_a: str, word_b: str, distance: int) -> bool:
    """Check if word_a and word_b appear within N words of each other."""
    words = text.split()
    positions_a = [i for i, w in enumerate(words) if word_a in w]
    positions_b = [i for i, w in enumerate(words) if word_b in w]
    for pa in positions_a:
        for pb in positions_b:
            if abs(pa - pb) <= distance:
                return True
    return False


def tag_posts_with_rules(project_id: int, analysis_run_id: int = None):
    """Apply rule-based topics to all posts."""
    session = get_session()
    topics = session.query(Topic).filter_by(project_id=project_id, source="manual").all()
    posts = session.query(RawPost).all()

    tagged = 0
    for post in posts:
        text = f"{post.title} {post.snippet}"
        for topic in topics:
            if not topic.rules_json:
                continue
            rules = json.loads(topic.rules_json) if isinstance(topic.rules_json, str) else topic.rules_json
            rule_str = rules.get("rule", "") if isinstance(rules, dict) else str(rules)
            if rule_str and _eval_rule(text, rule_str):
                existing = session.query(PostTopic).filter_by(
                    raw_post_id=post.id, topic_id=topic.id, analysis_run_id=analysis_run_id
                ).first()
                if not existing:
                    session.add(PostTopic(
                        raw_post_id=post.id, topic_id=topic.id, confidence=1.0,
                        analysis_run_id=analysis_run_id,
                    ))
                    tagged += 1

    session.commit()
    session.close()
    logger.info(f"Rule-based tagging: {tagged} post-topic pairs created.")
    return tagged


# -------------------------------------------------------
# LLM-discovered taxonomy
# -------------------------------------------------------

TAXONOMY_PROMPT = """Analyze the following sample of post titles and propose a concise taxonomy of categories.
{project_context}Return JSON: {{
  "categories": [{{"name": "Category Name", "description": "Brief description"}}],
  "guidelines": "Brief instruction for classifying posts"
}}
Rules:
- Maximum 10 categories plus "Other".
- Categories should be mutually exclusive and collectively exhaustive.
- Each category must have a clear, distinct scope."""


def discover_taxonomy(project_id: int, sample_size: int = 200, project_context: str = "") -> list[dict]:
    """Use LLM to discover topic taxonomy from sampled posts."""
    from ..db.models import ScrapeJob
    session = get_session()
    posts = (
        session.query(RawPost)
        .join(ScrapeJob, RawPost.scrape_job_id == ScrapeJob.id)
        .filter(ScrapeJob.project_id == project_id)
        .order_by(RawPost.id)
        .limit(sample_size)
        .all()
    )
    session.close()

    if not posts:
        return []

    titles_text = "\n".join(f"- {p.title}" for p in posts if p.title)

    client = get_client(azure_api)
    model = azure_api["deployment"]

    logger.info(f"Discovering taxonomy from {len(posts)} post titles using LLM ({model})...")

    prompt = TAXONOMY_PROMPT.format(project_context=project_context + "\n" if project_context else "")

    result = run_gpt(
        client=client, model_name=model,
        messages=[
            {"role": "system", "content": prompt},
            {"role": "user", "content": titles_text}
        ],
        response_type="json", max_tokens=2000
    )

    parsed = parse_json_string(result, client, model)
    categories = parsed.get("categories", [])

    # Save as topics (clear previous LLM-discovered topics first to avoid duplicates)
    session = get_session()
    old_llm_topics = session.query(Topic).filter_by(project_id=project_id, source="llm").all()
    if old_llm_topics:
        old_ids = [t.id for t in old_llm_topics]
        # Delete PostTopic rows referencing old LLM topics first (FK constraint)
        session.query(PostTopic).filter(PostTopic.topic_id.in_(old_ids)).delete(synchronize_session=False)
        session.query(Topic).filter(Topic.id.in_(old_ids)).delete(synchronize_session=False)
        session.flush()

    # Deduplicate by normalised name (LLM sometimes returns near-identical labels)
    seen = {}
    for cat in categories:
        key = cat["name"].strip().lower()
        if key not in seen:
            seen[key] = cat

    for cat in seen.values():
        topic = Topic(
            project_id=project_id,
            name=cat["name"].strip(),
            description=cat.get("description", ""),
            source="llm"
        )
        session.add(topic)
    session.commit()
    session.close()

    logger.info(f"Discovered {len(seen)} topics via LLM (deduped from {len(categories)}).")
    return list(seen.values())

    logger.info(f"Discovered {len(categories)} topics via LLM.")
    return categories


CLASSIFY_PROMPT = """Assign exactly ONE primary category from the list below.
{project_context}Return JSON: {{
  "category": "Category Name",
  "confidence": 0-100,
  "rationale": "brief reason",
  "topic_sentiment": "positive" | "negative" | "neutral" | "mixed",
  "topic_sentiment_score": float from -1.0 to 1.0 (sentiment specifically toward this topic)
}}
Categories: {categories}
If none fits well, use "Other".
Assess the sentiment *toward the assigned topic* (not overall post sentiment)."""


def classify_posts_llm(project_id: int, batch_size: int = 20, project_context: str = "",
                       analysis_run_id: int = None):
    """Classify posts into LLM-discovered topics."""
    session = get_session()
    topics = session.query(Topic).filter_by(project_id=project_id, source="llm").all()
    if not topics:
        logger.warning("No LLM topics found. Run discover_taxonomy first.")
        session.close()
        return 0

    topic_map = {t.name.lower(): t for t in topics}
    cat_names = [t.name for t in topics]

    # For a new run, classify ALL posts (no skip logic)
    if analysis_run_id:
        from ..db.models import ScrapeJob
        posts = (
            session.query(RawPost)
            .join(ScrapeJob, RawPost.scrape_job_id == ScrapeJob.id)
            .filter(ScrapeJob.project_id == project_id)
            .all()
        )
    else:
        # Legacy: skip already-classified
        already = session.query(PostTopic.raw_post_id).filter(
            PostTopic.topic_id.in_([t.id for t in topics])
        ).subquery()
        posts = session.query(RawPost).filter(
            ~RawPost.id.in_(session.query(already.c.raw_post_id))
        ).all()

    if not posts:
        logger.info("All posts already classified.")
        session.close()
        return 0

    total = len(posts)
    n_batches = (total + batch_size - 1) // batch_size

    client = get_client(azure_api_mini)
    model = azure_api_mini["deployment"]
    system_prompt = CLASSIFY_PROMPT.format(
        categories=", ".join(cat_names),
        project_context=project_context + "\n" if project_context else ""
    )

    logger.info(f"Classifying {total} posts into {len(cat_names)} categories using LLM ({model})...")

    classified = 0
    for i in range(0, len(posts), batch_size):
        batch_num = i // batch_size + 1
        batch = posts[i:i + batch_size]
        logger.info(f"  Classification batch {batch_num}/{n_batches}...")
        messages_list = [
            [{"role": "system", "content": system_prompt},
             {"role": "user", "content": f"Title: {p.title}\nSnippet: {p.snippet}"}]
            for p in batch
        ]

        results = parallel_run_gpt(
            client=client, model_name=model, messages_list=messages_list,
            response_type="json", max_tokens=200, max_workers=8
        )

        for post, result in zip(batch, results):
            try:
                parsed = parse_json_string(result) if isinstance(result, str) else result
                cat_name = parsed.get("category", "Other") if isinstance(parsed, dict) else "Other"
                confidence = float(parsed.get("confidence", 50)) / 100.0 if isinstance(parsed, dict) else 0.5

                topic = topic_map.get(cat_name.lower())
                if topic:
                    t_sent = parsed.get("topic_sentiment", "") if isinstance(parsed, dict) else ""
                    t_score = float(parsed.get("topic_sentiment_score", 0)) if isinstance(parsed, dict) else 0.0
                    rationale = parsed.get("rationale", "") if isinstance(parsed, dict) else ""
                    session.add(PostTopic(
                        raw_post_id=post.id, topic_id=topic.id, confidence=confidence,
                        topic_sentiment=t_sent,
                        topic_sentiment_score=t_score,
                        rationale=rationale,
                        analysis_run_id=analysis_run_id,
                    ))
                    classified += 1
            except Exception as e:
                logger.warning(f"Classification failed for post {post.id}: {e}")

        session.commit()

    session.close()
    logger.info(f"LLM classification: {classified} posts classified.")
    return classified
