"""
Standalone tag runner — runs tagging in its own process.
Can survive tool restarts.  Usage:

    python run_tag.py <project_id> <tag_id>

Progress is tracked in the DB (ThreadTag rows) and can be polled via the API.
"""
import logging
import sys
import os

# Ensure project root is on sys.path
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger(__name__)


def main():
    if len(sys.argv) < 3:
        print("Usage: python run_tag.py <project_id> <tag_id> [--continue]")
        sys.exit(1)

    project_id = int(sys.argv[1])
    tag_id = int(sys.argv[2])
    continue_mode = "--continue" in sys.argv

    from src.db.models import get_session, TagDefinition, ThreadTag, RawPost, ScrapeJob
    from src.db.store import staging_path, read_jsonl

    session = get_session()
    td = session.query(TagDefinition).get(tag_id)
    if not td:
        logger.error(f"Tag {tag_id} not found")
        session.close()
        sys.exit(1)

    if td.project_id != project_id:
        logger.error(f"Tag {tag_id} does not belong to project {project_id}")
        session.close()
        sys.exit(1)

    data_source = td.data_source or "combined"
    mode_label = "CONTINUE" if continue_mode else "FULL"
    logger.info(f"Tag: {td.name!r}  method={td.method}  model={td.model}  source={data_source}  mode={mode_label}")

    # Load threads
    if data_source == "fetched":
        posts = _load_fetched(project_id, session)
    else:
        job_ids = [j.id for j in session.query(ScrapeJob).filter_by(project_id=project_id).all()]
        posts = session.query(RawPost).filter(RawPost.scrape_job_id.in_(job_ids)).all() if job_ids else []

    total_all = len(posts)
    if total_all == 0:
        logger.error("No threads to tag")
        session.close()
        sys.exit(1)

    if continue_mode:
        # Skip posts already tagged
        if data_source == "fetched":
            already = {tt.source_url for tt in
                       session.query(ThreadTag.source_url).filter_by(tag_definition_id=tag_id).all()
                       if tt.source_url}
            posts = [p for p in posts if p.get("url", "") not in already]
        else:
            already = {tt.raw_post_id for tt in
                       session.query(ThreadTag.raw_post_id).filter_by(tag_definition_id=tag_id).all()
                       if tt.raw_post_id}
            posts = [p for p in posts if p.id not in already]
        logger.info(f"Continue: {len(already)} already tagged, {len(posts)} remaining of {total_all}")
    else:
        # Full mode: delete existing tags
        deleted = session.query(ThreadTag).filter_by(tag_definition_id=tag_id).delete()
        session.commit()
        if deleted:
            logger.info(f"Cleared {deleted} existing tag results")

    if not posts:
        logger.info("Nothing to tag — all threads already tagged")
        session.close()
        input("\nPress Enter to close...")
        return

    logger.info(f"Tagging {len(posts)} threads...")

    try:
        if td.method == "keyword":
            _run_keyword(session, td, posts, data_source)
        else:
            _run_llm(session, td, posts, data_source)
        logger.info("Tagging complete!")
    except KeyboardInterrupt:
        session.commit()
        logger.warning("Interrupted — partial results saved")
    except Exception:
        logger.exception("Tagging failed")
    finally:
        session.close()

    input("\nPress Enter to close...")


def _load_fetched(project_id, session):
    from src.db.models import ScrapeJob
    from src.db.store import staging_path, read_jsonl
    jobs = session.query(ScrapeJob).filter_by(project_id=project_id).all()
    items = []
    seen = set()
    for job in jobs:
        fp = staging_path(job.id, project_id) / "fetched.jsonl"
        if not fp.exists():
            continue
        for rec in read_jsonl(fp):
            url = rec.get("url", "")
            if url and url not in seen:
                seen.add(url)
                items.append(rec)
    return items


def _build_thread_text(post, data_source, max_chars=9000):
    """Build full thread text (title + body + comments) for LLM tagging."""
    from pathlib import Path
    from src.db.store import read_jsonl

    if data_source == "fetched":
        title = post.get("title", "")
        body = post.get("body", "") or post.get("snippet", "")
        subreddit = post.get("subreddit", "")
        comments = post.get("comments") or []
    else:
        title = post.title or ""
        subreddit = post.subreddit or ""
        body, comments = "", []
        fp = str(post.file_path or "")
        if fp:
            p = Path(fp)
            if not p.exists():
                root = Path(__file__).resolve().parent
                p = root / fp
            if p.exists():
                try:
                    records = read_jsonl(p)
                    raw = next((r for r in records if r.get("source_url") == post.source_url), None)
                    if not raw and records:
                        raw = records[0]
                    if raw:
                        body = str(raw.get("body", "") or "")
                        comments = raw.get("comments") or []
                except Exception:
                    pass
        if not body:
            body = post.snippet or ""

    parts = [f"Title: {title}"]
    if body:
        parts.append(f"Body: {body[:3000]}")
    parts.append(f"Subreddit: {subreddit}")

    if comments:
        comment_lines = []
        for c in comments[:30]:
            cbody = ""
            if isinstance(c, dict):
                cbody = str(c.get("body", "") or "").strip()
            if cbody:
                comment_lines.append(f"- {cbody[:300]}")
        if comment_lines:
            parts.append(f"Comments ({len(comment_lines)}):\n" + "\n".join(comment_lines))

    return "\n".join(parts)[:max_chars]


def _run_keyword(session, td, posts, data_source):
    import json as json_mod
    import re
    from src.db.models import ThreadTag

    try:
        keywords = json_mod.loads(td.config) if td.config else []
    except json_mod.JSONDecodeError:
        keywords = [k.strip() for k in td.config.split(",") if k.strip()]

    patterns = [re.compile(re.escape(kw), re.IGNORECASE) for kw in keywords if kw]
    matched_count = 0

    for i, post in enumerate(posts):
        # Use full thread text for keyword matching
        text = _build_thread_text(post, data_source)

        matched_kws = [kw for kw, pat in zip(keywords, patterns) if pat.search(text)]

        tt = ThreadTag(
            tag_definition_id=td.id,
            matched=len(matched_kws) > 0,
            score=len(matched_kws) / max(len(keywords), 1),
            reason=", ".join(matched_kws) if matched_kws else "",
        )
        if data_source == "fetched":
            tt.source_url = post.get("url", "")
        else:
            tt.raw_post_id = post.id
        session.add(tt)

        if matched_kws:
            matched_count += 1
        if (i + 1) % 100 == 0:
            session.commit()
            logger.info(f"  {i+1}/{len(posts)} tagged  ({matched_count} matched)")

    session.commit()
    logger.info(f"Keyword tagging done: {matched_count}/{len(posts)} matched")


def _run_llm(session, td, posts, data_source):
    from src.llm.gpt_tools import get_client, parallel_run_gpt, parse_json_string
    from src.llm import gpt_config
    from src.db.models import ThreadTag

    MODEL_MAP = {
        "gpt-4.1": "azure_api",
        "gpt-4.1-mini": "azure_api_mini",
        "gpt-4.1-nano": "azure_api_nano",
        "gpt-5-mini": "azure_api_5_mini",
        "gpt-5.4-mini": "azure_api_5_4_mini",
        "gpt-5.1": "azure_api_5",
    }
    config_attr = MODEL_MAP.get(td.model, "azure_api_nano")
    api_config = getattr(gpt_config, config_attr)
    client = get_client(api_config)
    model = api_config["deployment"]

    system_prompt = (
        f"{td.config}\n\n"
        'Respond with JSON: {"match": true/false, "score": 0.0-1.0, "reason": "brief explanation"}'
    )

    BATCH = 50
    matched_count = 0
    errors = 0

    for batch_start in range(0, len(posts), BATCH):
        batch = posts[batch_start:batch_start + BATCH]
        messages_list = []
        for post in batch:
            user_text = _build_thread_text(post, data_source)
            messages_list.append([
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_text},
            ])

        results = parallel_run_gpt(
            client=client, model_name=model, messages_list=messages_list,
            response_type="json", max_tokens=150, max_workers=8,
        )

        for post, result in zip(batch, results):
            try:
                parsed = parse_json_string(result) if isinstance(result, str) else result
                is_match = parsed.get("match", False) if isinstance(parsed, dict) else False
                score = float(parsed.get("score", 0.0)) if isinstance(parsed, dict) else 0.0
                reason = parsed.get("reason", "") if isinstance(parsed, dict) else str(result)[:200]
            except Exception:
                is_match = False
                score = 0.0
                reason = f"parse error: {str(result)[:100]}"
                errors += 1

            tt = ThreadTag(
                tag_definition_id=td.id,
                matched=is_match,
                score=score,
                reason=reason,
            )
            if data_source == "fetched":
                tt.source_url = post.get("url", "")
            else:
                tt.raw_post_id = post.id
            session.add(tt)

            if is_match:
                matched_count += 1

        session.commit()
        done = min(batch_start + len(batch), len(posts))
        logger.info(f"  {done}/{len(posts)} tagged  ({matched_count} matched, {errors} errors)")

    logger.info(f"LLM tagging done: {matched_count}/{len(posts)} matched, {errors} errors")


if __name__ == "__main__":
    main()
