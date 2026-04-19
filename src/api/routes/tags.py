"""
Thread tagging API — define named tags and apply them to threads via LLM or keywords.
Tags are project-scoped classifications stored in the DB.  Analysis can filter by tags.
"""
import json as json_mod
import logging
import re
from threading import Thread as BgThread

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from typing import Optional

from ...db.models import (
    get_session, TagDefinition, ThreadTag, RawPost, ScrapeJob
)
from ...db.store import staging_path, read_jsonl

logger = logging.getLogger(__name__)
router = APIRouter()


# ── Request / response schemas ───────────────────────────────────────

class TagDefCreate(BaseModel):
    name: str
    method: str = "llm"        # "llm", "keyword", "prescreen", "supplemental", "both"
    config: str = ""           # prompt (llm/hybrid) or JSON keyword list (keyword-only)
    keyword_config: str = ""   # keywords/regex for hybrid modes
    model: str = "gpt-4.1-nano"
    data_source: str = "combined"  # "combined" (RawPost DB) or "fetched" (staging JSONL)
    max_body_chars: int = 3000
    max_comments: int = 30
    max_comment_chars: int = 300
    max_total_chars: int = 9000

class TagDefUpdate(BaseModel):
    name: Optional[str] = None
    method: Optional[str] = None
    config: Optional[str] = None
    keyword_config: Optional[str] = None
    model: Optional[str] = None
    data_source: Optional[str] = None
    max_body_chars: Optional[int] = None
    max_comments: Optional[int] = None
    max_comment_chars: Optional[int] = None
    max_total_chars: Optional[int] = None


# ── CRUD ─────────────────────────────────────────────────────────────

@router.get("/{project_id}")
def list_tags(project_id: int):
    """List all tag definitions for a project with stats."""
    session = get_session()
    defs = session.query(TagDefinition).filter_by(project_id=project_id).all()
    result = []
    for td in defs:
        total = session.query(ThreadTag).filter_by(tag_definition_id=td.id).count()
        matched = session.query(ThreadTag).filter_by(tag_definition_id=td.id, matched=True).count()
        result.append({
            "id": td.id,
            "name": td.name,
            "method": td.method,
            "config": td.config,
            "keyword_config": td.keyword_config or "",
            "model": td.model,
            "data_source": td.data_source or "combined",
            "max_body_chars": td.max_body_chars or 3000,
            "max_comments": td.max_comments or 30,
            "max_comment_chars": td.max_comment_chars or 300,
            "max_total_chars": td.max_total_chars or 9000,
            "total_tagged": total,
            "total_matched": matched,
            "created_at": str(td.created_at),
            "updated_at": str(td.updated_at),
        })
    session.close()
    return result


@router.post("/{project_id}")
def create_tag(project_id: int, body: TagDefCreate):
    session = get_session()
    existing = session.query(TagDefinition).filter_by(
        project_id=project_id, name=body.name
    ).first()
    if existing:
        session.close()
        raise HTTPException(400, f"Tag '{body.name}' already exists in this project")
    td = TagDefinition(
        project_id=project_id,
        name=body.name,
        method=body.method,
        config=body.config,
        keyword_config=body.keyword_config,
        model=body.model,
        data_source=body.data_source,
        max_body_chars=body.max_body_chars,
        max_comments=body.max_comments,
        max_comment_chars=body.max_comment_chars,
        max_total_chars=body.max_total_chars,
    )
    session.add(td)
    session.commit()
    tid = td.id
    session.close()
    return {"id": tid, "detail": "created"}


@router.put("/{project_id}/{tag_id}")
def update_tag(project_id: int, tag_id: int, body: TagDefUpdate):
    session = get_session()
    td = session.query(TagDefinition).filter_by(id=tag_id, project_id=project_id).first()
    if not td:
        session.close()
        raise HTTPException(404, "Tag not found")
    if body.name is not None:
        td.name = body.name
    if body.method is not None:
        td.method = body.method
    if body.config is not None:
        td.config = body.config
    if body.keyword_config is not None:
        td.keyword_config = body.keyword_config
    if body.model is not None:
        td.model = body.model
    if body.data_source is not None:
        td.data_source = body.data_source
    if body.max_body_chars is not None:
        td.max_body_chars = body.max_body_chars
    if body.max_comments is not None:
        td.max_comments = body.max_comments
    if body.max_comment_chars is not None:
        td.max_comment_chars = body.max_comment_chars
    if body.max_total_chars is not None:
        td.max_total_chars = body.max_total_chars
    session.commit()
    session.close()
    return {"detail": "updated"}


@router.delete("/{project_id}/{tag_id}")
def delete_tag(project_id: int, tag_id: int):
    session = get_session()
    td = session.query(TagDefinition).filter_by(id=tag_id, project_id=project_id).first()
    if not td:
        session.close()
        raise HTTPException(404, "Tag not found")
    session.delete(td)  # cascades to ThreadTag rows
    session.commit()
    session.close()
    return {"detail": "deleted"}


# ── Run tagging ──────────────────────────────────────────────────────

# In-memory progress tracking (simple, single-server)
import threading as _threading
_tag_progress: dict = {}  # tag_id -> {state, done, total, matched, errors}
_tag_progress_lock = _threading.Lock()


@router.post("/{project_id}/{tag_id}/run")
def run_tag(project_id: int, tag_id: int, mode: str = "full", job_ids: str = "", max_workers: int = 8):
    """Run (or re-run) tagging.  mode=full (delete existing, tag all) or continue (skip already tagged).
    job_ids: comma-separated list of job IDs to scope tagging to specific datasets.
    max_workers: number of parallel LLM threads (default 8)."""
    session = get_session()
    td = session.query(TagDefinition).filter_by(id=tag_id, project_id=project_id).first()
    if not td:
        session.close()
        raise HTTPException(404, "Tag not found")

    data_source = td.data_source or "combined"
    _job_id_list = [j.strip() for j in job_ids.split(",") if j.strip()] if job_ids else []

    if data_source == "fetched":
        total = _count_fetched_items(project_id, session, job_id_list=_job_id_list or None)
    else:
        if _job_id_list:
            q_job_ids = _job_id_list
        else:
            q_job_ids = [j.id for j in session.query(ScrapeJob).filter_by(project_id=project_id).all()]
        total = session.query(RawPost).filter(RawPost.scrape_job_id.in_(q_job_ids)).count() if q_job_ids else 0

    session.close()

    if total == 0:
        raise HTTPException(400, "No threads to tag. Fetch data first.")

    _tag_progress[tag_id] = {"state": "running", "done": 0, "total": total, "matched": 0, "errors": 0}

    bg = BgThread(target=_run_tagging_bg, args=(project_id, tag_id, mode, _job_id_list or None, max(1, max_workers)), daemon=True)
    bg.start()
    return {"detail": "started", "total": total, "mode": mode}


@router.get("/{project_id}/{tag_id}/progress")
def tag_progress(project_id: int, tag_id: int):
    return _tag_progress.get(tag_id, {"state": "idle", "done": 0, "total": 0, "matched": 0, "errors": 0})


@router.post("/{project_id}/preview-prompt")
def preview_tag_prompt(project_id: int, body: dict):
    """Return the full combined system prompt that will be sent to the LLM."""
    user_prompt = body.get("prompt", "")
    return {"system_prompt": _build_tag_system_prompt(user_prompt)}


@router.post("/{project_id}/{tag_id}/review")
def review_tag(project_id: int, tag_id: int, body: dict):
    """Human review: set score to 0 or 1 for specific thread tags."""
    thread_tag_ids = body.get("ids", [])
    new_score = float(body.get("score", 0))
    if new_score not in (0.0, 1.0):
        from fastapi import HTTPException
        raise HTTPException(status_code=400, detail="Score must be 0 or 1")
    session = get_session()
    updated = 0
    for tt_id in thread_tag_ids:
        tt = session.query(ThreadTag).get(tt_id)
        if tt and tt.tag_definition_id == tag_id:
            tt.score = new_score
            tt.matched = new_score >= 1.0
            tt.reviewed = True
            updated += 1
    session.commit()
    session.close()
    return {"updated": updated}


@router.post("/{project_id}/{tag_id}/resolve-uncertain")
def resolve_uncertain(project_id: int, tag_id: int, body: dict):
    """Bulk-resolve ALL remaining uncertain (0.5) or failed (-1) thread tags to 0 or 1."""
    new_score = float(body.get("score", 0))
    if new_score not in (0.0, 1.0):
        from fastapi import HTTPException
        raise HTTPException(status_code=400, detail="Score must be 0 or 1")
    session = get_session()
    tags = session.query(ThreadTag).filter(
        ThreadTag.tag_definition_id == tag_id,
        ThreadTag.score.in_([0.5, -1.0]),
        ThreadTag.reviewed == False,
    ).all()
    for tt in tags:
        tt.score = new_score
        tt.matched = new_score >= 1.0
        tt.reviewed = True
    session.commit()
    count = len(tags)
    session.close()
    return {"updated": count}


@router.get("/{project_id}/{tag_id}/results")
def tag_results(project_id: int, tag_id: int, page: int = 1, page_size: int = 50,
                filter: str = "all"):
    """Get tagging results for a specific tag.  filter: all | matched | unmatched | uncertain"""
    session = get_session()
    td = session.query(TagDefinition).filter_by(id=tag_id, project_id=project_id).first()
    data_source = (td.data_source if td else None) or "combined"

    def _apply_filter(q):
        if filter == "matched":
            return q.filter(ThreadTag.score >= 1.0)
        elif filter == "unmatched":
            return q.filter(ThreadTag.score <= 0.0)
        elif filter == "uncertain":
            return q.filter(ThreadTag.score > 0.0, ThreadTag.score < 1.0)
        return q

    if data_source == "fetched":
        q = session.query(ThreadTag).filter(ThreadTag.tag_definition_id == tag_id)
        q = _apply_filter(q)
        total = q.count()
        rows = q.order_by(ThreadTag.score.desc()).offset((page - 1) * page_size).limit(page_size).all()
        items = []
        for tt in rows:
            items.append({
                "id": tt.id,
                "raw_post_id": tt.raw_post_id or 0,
                "title": "",
                "source_url": tt.source_url or "",
                "subreddit": "",
                "matched": tt.matched,
                "score": tt.score,
                "reviewed": bool(tt.reviewed) if hasattr(tt, 'reviewed') else False,
                "tagged_at": str(tt.tagged_at),
            })
        session.close()
        items = _enrich_fetched_results(items, project_id)
        return {"items": items, "total": total, "page": page, "page_size": page_size}

    q = session.query(ThreadTag, RawPost).join(RawPost, ThreadTag.raw_post_id == RawPost.id).filter(
        ThreadTag.tag_definition_id == tag_id
    )
    q = _apply_filter(q)
    total = q.count()
    rows = q.order_by(ThreadTag.score.desc()).offset((page - 1) * page_size).limit(page_size).all()
    items = []
    for tt, rp in rows:
        items.append({
            "id": tt.id,
            "raw_post_id": rp.id,
            "title": rp.title,
            "source_url": rp.source_url,
            "subreddit": rp.subreddit,
            "matched": tt.matched,
            "score": tt.score,
            "reviewed": bool(tt.reviewed) if hasattr(tt, 'reviewed') else False,
            "tagged_at": str(tt.tagged_at),
        })
    session.close()
    return {"items": items, "total": total, "page": page, "page_size": page_size}


@router.get("/{project_id}/{tag_id}/score-distribution")
def tag_score_distribution(project_id: int, tag_id: int):
    """Return score distribution for a tag: histogram buckets and sample posts at each level."""
    session = get_session()
    td = session.query(TagDefinition).filter_by(id=tag_id, project_id=project_id).first()
    if not td:
        session.close()
        return {"buckets": [], "total": 0}

    # Get all scores for this tag
    rows = session.query(ThreadTag.score).filter(ThreadTag.tag_definition_id == tag_id).all()
    all_scores = [r[0] for r in rows]
    total = len(all_scores)

    if total == 0:
        session.close()
        return {"buckets": [], "total": 0}

    # Build histogram: 0.0, 0.1, 0.2, ..., 1.0  (11 buckets)
    buckets = []
    for i in range(11):
        lo = round(i * 0.1, 1)
        hi = round(lo + 0.1, 1) if i < 10 else 1.01
        count = sum(1 for s in all_scores if lo <= s < hi) if i < 10 else sum(1 for s in all_scores if s >= 1.0)
        buckets.append({"min": lo, "count": count})

    # Get sample posts at different score levels for inspection
    data_source = td.data_source or "combined"
    samples = []
    sample_thresholds = [0.0, 0.2, 0.4, 0.5, 0.6, 0.8, 1.0]
    for threshold in sample_thresholds:
        if data_source == "fetched":
            q = session.query(ThreadTag).filter(
                ThreadTag.tag_definition_id == tag_id,
                ThreadTag.score >= threshold,
                ThreadTag.score < threshold + 0.1 if threshold < 1.0 else ThreadTag.score >= 1.0,
            ).limit(3).all()
            for tt in q:
                samples.append({
                    "score": tt.score,
                    "source_url": tt.source_url or "",
                    "title": "",
                    "subreddit": "",
                })
        else:
            q = session.query(ThreadTag, RawPost).join(
                RawPost, ThreadTag.raw_post_id == RawPost.id
            ).filter(
                ThreadTag.tag_definition_id == tag_id,
                ThreadTag.score >= threshold,
                ThreadTag.score < threshold + 0.1 if threshold < 1.0 else ThreadTag.score >= 1.0,
            ).limit(3).all()
            for tt, rp in q:
                samples.append({
                    "score": tt.score,
                    "source_url": rp.source_url,
                    "title": rp.title,
                    "subreddit": rp.subreddit,
                })

    session.close()
    return {"buckets": buckets, "total": total, "samples": samples}


# ── Get all tags for threads (for Analysis filtering) ───────────────

@router.get("/{project_id}/thread-tags")
def get_thread_tags(project_id: int):
    """Return tag_name -> list of raw_post_ids that matched, for filtering in Analysis."""
    session = get_session()
    defs = session.query(TagDefinition).filter_by(project_id=project_id).all()
    result = {}
    for td in defs:
        matched_ids = [
            tt.raw_post_id for tt in
            session.query(ThreadTag).filter_by(tag_definition_id=td.id, matched=True).all()
        ]
        result[td.name] = {"tag_id": td.id, "count": len(matched_ids), "post_ids": matched_ids}
    session.close()
    return result


# ── Background tagging worker ────────────────────────────────────────

def _run_tagging_bg(project_id: int, tag_id: int, mode: str = "full", job_id_list: list[str] = None, max_workers: int = 8):
    """Execute tagging in background thread."""
    try:
        session = get_session()
        td = session.query(TagDefinition).get(tag_id)
        if not td:
            _tag_progress[tag_id] = {"state": "failed", "done": 0, "total": 0, "matched": 0, "errors": 0}
            session.close()
            return

        data_source = td.data_source or "combined"

        if mode == "full":
            # Delete existing tags for this definition (re-run)
            session.query(ThreadTag).filter_by(tag_definition_id=tag_id).delete()
            session.commit()

        if data_source == "fetched":
            posts = _load_fetched_items(project_id, session, job_id_list=job_id_list)
        else:
            if job_id_list:
                q_job_ids = job_id_list
            else:
                q_job_ids = [j.id for j in session.query(ScrapeJob).filter_by(project_id=project_id).all()]
            posts = session.query(RawPost).filter(RawPost.scrape_job_id.in_(q_job_ids)).all() if q_job_ids else []
            # Deduplicate by raw_post_id (multiple datasets may reference overlapping posts)
            seen_ids = set()
            deduped = []
            for p in posts:
                if p.id not in seen_ids:
                    seen_ids.add(p.id)
                    deduped.append(p)
            posts = deduped

        if mode == "continue":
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
            logger.info(f"Continue mode: {len(already)} already tagged, {len(posts)} remaining")

        _tag_progress[tag_id]["total"] = len(posts)

        text_params = {
            "max_body_chars": td.max_body_chars or 3000,
            "max_comments": td.max_comments or 30,
            "max_comment_chars": td.max_comment_chars or 300,
            "max_total_chars": td.max_total_chars or 9000,
        }

        if td.method == "keyword":
            _run_keyword_tagging(session, td, posts, data_source, text_params=text_params)
        elif td.method in ("prescreen", "supplemental", "both"):
            _run_hybrid_tagging(session, td, posts, data_source,
                                max_workers=max_workers, text_params=text_params)
        else:
            _run_llm_tagging(session, td, posts, data_source, max_workers=max_workers,
                             text_params=text_params)

        session.close()
        _tag_progress[tag_id]["state"] = "done"
    except Exception as e:
        logger.exception(f"Tagging failed for tag {tag_id}")
        _tag_progress[tag_id]["state"] = "failed"
        _tag_progress[tag_id]["errors"] += 1


def _run_keyword_tagging(session, td: TagDefinition, posts: list, data_source: str = "combined",
                         progress_offset: int = 0, text_params: dict = None):
    """Tag threads by keyword/phrase matching."""
    kw_config = td.config  # for keyword-only mode, keywords are in config
    try:
        keywords = json_mod.loads(kw_config) if kw_config else []
    except json_mod.JSONDecodeError:
        keywords = [k.strip() for k in kw_config.split(",") if k.strip()]

    patterns = [re.compile(re.escape(kw), re.IGNORECASE) for kw in keywords if kw]

    tp = text_params or {}
    for i, post in enumerate(posts):
        # Use full thread text (body + comments) for keyword matching
        text = _build_tag_thread_text(post, data_source, **tp)
        matched_kws = []
        for kw, pat in zip(keywords, patterns):
            if pat.search(text):
                matched_kws.append(kw)

        is_match = len(matched_kws) > 0
        score = len(matched_kws) / max(len(keywords), 1)
        reason = ", ".join(matched_kws) if matched_kws else ""

        # Check for existing tag to avoid UNIQUE constraint violation
        post_id = post.id if data_source != "fetched" else None
        post_url = post.get("url", "") if data_source == "fetched" else ""
        existing = None
        if post_id:
            existing = session.query(ThreadTag).filter_by(
                raw_post_id=post_id, tag_definition_id=td.id
            ).first()
        elif post_url:
            existing = session.query(ThreadTag).filter_by(
                source_url=post_url, tag_definition_id=td.id
            ).first()

        if existing:
            existing.matched = is_match
            existing.score = score
            existing.reason = reason
        else:
            tt = ThreadTag(
                tag_definition_id=td.id,
                matched=is_match,
                score=score,
                reason=reason,
            )
            if data_source == "fetched":
                tt.source_url = post_url
            else:
                tt.raw_post_id = post_id
            session.add(tt)

        _tag_progress[td.id]["done"] = progress_offset + i + 1
        if matched_kws:
            _tag_progress[td.id]["matched"] += 1

        if (i + 1) % 100 == 0:
            session.commit()

    session.commit()


def _build_tag_system_prompt(user_prompt: str) -> str:
    """Build the full system prompt for LLM tagging, combining user prompt with standard instructions."""
    return (
        f"{user_prompt}\n\n"
        "Your task: decide whether to KEEP or DISCARD this thread.\n\n"
        "KEEP (score 1) if ANY of the following are true:\n"
        "  - The post title, body, or ANY comment mentions or discusses a relevant topic\n"
        "  - A relevant entity is mentioned even briefly or in passing "
        "(e.g. as a recommendation, comparison, or personal anecdote)\n"
        "  - The thread is posted in a subreddit dedicated to a relevant entity\n\n"
        "DISCARD (score 0) ONLY if the thread has genuinely nothing to do with the topic — "
        "no mention, no reference, no indirect discussion in any part of the thread.\n\n"
        "When in doubt, KEEP. Err heavily on the side of inclusion.\n\n"
        "Respond with ONLY a JSON object: {\"score\": N} where N is 1 (keep) or 0 (discard)."
    )


def _run_llm_tagging(session, td: TagDefinition, posts: list, data_source: str = "combined",
                     progress_offset: int = 0, max_workers: int = 8, text_params: dict = None):
    """Tag threads using LLM classification. Feeds full thread content (body + comments)."""
    from ...llm.gpt_tools import get_client, parallel_run_gpt, parse_json_string
    from ...llm import gpt_config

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

    system_prompt = _build_tag_system_prompt(td.config)

    tp = text_params or {}
    # Process in batches to show progress and avoid memory issues
    BATCH = 50
    for batch_start in range(0, len(posts), BATCH):
        batch = posts[batch_start:batch_start + BATCH]
        messages_list = []
        for post in batch:
            user_text = _build_tag_thread_text(post, data_source, **tp)
            messages_list.append([
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_text},
            ])

        results = parallel_run_gpt(
            client=client, model_name=model, messages_list=messages_list,
            response_type="json", max_tokens=500, max_workers=max_workers,
        )

        for post, result in zip(batch, results):
            try:
                parsed = parse_json_string(result) if isinstance(result, str) else result
                if not isinstance(parsed, dict) or "score" not in parsed:
                    raise ValueError(f"Unparseable response: {str(result)[:200]}")
                raw_score = float(parsed["score"])
                score = 1.0 if raw_score >= 0.5 else 0.0
                is_match = score >= 1.0
                reason = ""
            except Exception as e:
                is_match = False
                score = -1.0  # distinguishable from real 0
                reason = f"parse_error: {str(e)[:200]}"
                _tag_progress[td.id]["errors"] += 1

            # Check for existing tag to avoid UNIQUE constraint violation
            post_id = post.id if data_source != "fetched" else None
            post_url = post.get("url", "") if data_source == "fetched" else ""
            existing = None
            if post_id:
                existing = session.query(ThreadTag).filter_by(
                    raw_post_id=post_id, tag_definition_id=td.id
                ).first()
            elif post_url:
                existing = session.query(ThreadTag).filter_by(
                    source_url=post_url, tag_definition_id=td.id
                ).first()

            if existing:
                # Update in place instead of inserting a duplicate
                existing.matched = is_match
                existing.score = score
                existing.reason = reason
            else:
                tt = ThreadTag(
                    tag_definition_id=td.id,
                    matched=is_match,
                    score=score,
                    reason=reason,
                )
                if data_source == "fetched":
                    tt.source_url = post_url
                else:
                    tt.raw_post_id = post_id
                session.add(tt)

            if is_match:
                _tag_progress[td.id]["matched"] += 1

        session.commit()
        _tag_progress[td.id]["done"] = progress_offset + min(batch_start + len(batch), len(posts))


def _run_hybrid_tagging(session, td: TagDefinition, posts: list, data_source: str = "combined",
                        max_workers: int = 8, text_params: dict = None):
    """Hybrid tagging: combines keyword/regex matching with LLM classification.

    Modes:
      prescreen    — regex first; only send regex-positive posts to LLM. LLM decides final score.
      supplemental — regex first; regex-positive posts are auto-kept (score 1).
                     Regex-negative posts go to LLM for a second chance.
      both         — run keyword AND LLM on all posts; both must agree to match.
    """
    from ...llm.gpt_tools import get_client, parallel_run_gpt, parse_json_string
    from ...llm import gpt_config

    tp = text_params or {}

    # Parse keyword config (stored in keyword_config for hybrid modes)
    kw_raw = td.keyword_config or ""
    try:
        keywords = json_mod.loads(kw_raw) if kw_raw else []
    except json_mod.JSONDecodeError:
        keywords = [k.strip() for k in kw_raw.split(",") if k.strip()]
    patterns = [re.compile(re.escape(kw), re.IGNORECASE) for kw in keywords if kw]

    # --- Phase 1: keyword matching on all posts ---
    kw_results = {}  # index -> (bool, matched_kws)
    for i, post in enumerate(posts):
        text = _build_tag_thread_text(post, data_source, **tp)
        matched_kws = [kw for kw, pat in zip(keywords, patterns) if pat.search(text)]
        kw_results[i] = (len(matched_kws) > 0, matched_kws)

    # --- Decide which posts need LLM ---
    if td.method == "prescreen":
        # Only regex-positive posts go to LLM
        llm_indices = [i for i, (hit, _) in kw_results.items() if hit]
    elif td.method == "supplemental":
        # Only regex-negative posts go to LLM (regex-positive are auto-kept)
        llm_indices = [i for i, (hit, _) in kw_results.items() if not hit]
    else:  # "both"
        # All posts go to LLM
        llm_indices = list(range(len(posts)))

    # --- Phase 2: LLM on selected posts ---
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
    system_prompt = _build_tag_system_prompt(td.config)

    llm_scores = {}  # index -> (score, reason)
    BATCH = 50
    for batch_start in range(0, len(llm_indices), BATCH):
        batch_idx = llm_indices[batch_start:batch_start + BATCH]
        messages_list = []
        for idx in batch_idx:
            user_text = _build_tag_thread_text(posts[idx], data_source, **tp)
            messages_list.append([
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_text},
            ])
        results = parallel_run_gpt(
            client=client, model_name=model, messages_list=messages_list,
            response_type="json", max_tokens=500, max_workers=max_workers,
        )
        for idx, result in zip(batch_idx, results):
            try:
                parsed = parse_json_string(result) if isinstance(result, str) else result
                if not isinstance(parsed, dict) or "score" not in parsed:
                    raise ValueError(f"Unparseable response: {str(result)[:200]}")
                raw_score = float(parsed["score"])
                llm_scores[idx] = (1.0 if raw_score >= 0.5 else 0.0, "")
            except Exception as e:
                llm_scores[idx] = (-1.0, f"parse_error: {str(e)[:200]}")
                _tag_progress[td.id]["errors"] += 1

    # --- Phase 3: combine results and persist ---
    for i, post in enumerate(posts):
        kw_hit, matched_kws = kw_results[i]
        kw_reason = ", ".join(matched_kws) if matched_kws else ""

        if td.method == "prescreen":
            if not kw_hit:
                # Regex negative → skip LLM, discard
                score, is_match, reason = 0.0, False, "regex:no_match"
            else:
                # Regex positive → use LLM result
                llm_sc, llm_reason = llm_scores.get(i, (-1.0, "missing"))
                score = llm_sc
                is_match = score >= 1.0
                reason = f"regex:[{kw_reason}] llm:{score}" + (f" {llm_reason}" if llm_reason else "")
        elif td.method == "supplemental":
            if kw_hit:
                # Regex positive → auto-keep, skip LLM
                score, is_match = 1.0, True
                reason = f"regex:[{kw_reason}]"
            else:
                # Regex negative → use LLM as second chance
                llm_sc, llm_reason = llm_scores.get(i, (-1.0, "missing"))
                score = llm_sc
                is_match = score >= 1.0
                reason = f"llm:{score}" + (f" {llm_reason}" if llm_reason else "")
        else:  # "both"
            llm_sc, llm_reason = llm_scores.get(i, (-1.0, "missing"))
            if kw_hit and llm_sc >= 1.0:
                score, is_match = 1.0, True
                reason = f"regex:[{kw_reason}] llm:1.0"
            else:
                score, is_match = 0.0, False
                parts = []
                parts.append(f"regex:{'[' + kw_reason + ']' if kw_hit else 'no_match'}")
                parts.append(f"llm:{llm_sc}" + (f" {llm_reason}" if llm_reason else ""))
                reason = " ".join(parts)

        # Persist (upsert)
        post_id = post.id if data_source != "fetched" else None
        post_url = post.get("url", "") if data_source == "fetched" else ""
        existing = None
        if post_id:
            existing = session.query(ThreadTag).filter_by(
                raw_post_id=post_id, tag_definition_id=td.id
            ).first()
        elif post_url:
            existing = session.query(ThreadTag).filter_by(
                source_url=post_url, tag_definition_id=td.id
            ).first()

        if existing:
            existing.matched = is_match
            existing.score = score
            existing.reason = reason
        else:
            tt = ThreadTag(
                tag_definition_id=td.id,
                matched=is_match,
                score=score,
                reason=reason,
            )
            if data_source == "fetched":
                tt.source_url = post_url
            else:
                tt.raw_post_id = post_id
            session.add(tt)

        _tag_progress[td.id]["done"] = i + 1
        if is_match:
            _tag_progress[td.id]["matched"] += 1

        if (i + 1) % 100 == 0:
            session.commit()

    session.commit()


# ── Helpers for building thread text ─────────────────────────────────

def _build_tag_thread_text(post, data_source: str, max_total_chars: int = 9000,
                           max_body_chars: int = 3000, max_comments: int = 30,
                           max_comment_chars: int = 300) -> str:
    """Build full thread text (title + body + comments) for LLM tagging.
    Works with both RawPost objects (combined) and dicts (fetched)."""
    from pathlib import Path

    if data_source == "fetched":
        title = post.get("title", "")
        body = post.get("body", "") or post.get("snippet", "")
        subreddit = post.get("subreddit", "")
        score = post.get("score", 0)
        num_comments = post.get("num_comments", 0)
        comments = post.get("comments") or []
    else:
        # Combined: RawPost — load full content from file_path
        title = post.title or ""
        subreddit = post.subreddit or ""
        score = post.score or 0
        num_comments = post.num_comments or 0
        body, comments = _load_rawpost_content(post)

    parts = [f"Title: {title}"]
    if body:
        parts.append(f"Body: {body[:max_body_chars]}")
    parts.append(f"Subreddit: {subreddit}")
    parts.append(f"Score: {score}  |  Comments: {num_comments}")

    if comments:
        comment_lines = []
        for c in comments[:max_comments]:
            cbody = ""
            if isinstance(c, dict):
                cbody = str(c.get("body", "") or "").strip()
            if cbody:
                comment_lines.append(f"- {cbody[:max_comment_chars]}")
        if comment_lines:
            parts.append(f"Comments ({len(comment_lines)}):\n" + "\n".join(comment_lines))

    return "\n".join(parts)[:max_total_chars]


def _load_rawpost_content(post) -> tuple[str, list]:
    """Load full body + comments from a RawPost's file_path. Falls back to snippet."""
    from pathlib import Path
    fp = str(post.file_path or "")
    if not fp:
        return post.snippet or "", []
    p = Path(fp)
    if not p.exists():
        root = Path(__file__).resolve().parents[3]
        p = root / fp
    if not p.exists():
        return post.snippet or "", []
    try:
        records = read_jsonl(p)
    except Exception:
        return post.snippet or "", []
    raw = next((r for r in records if r.get("source_url") == post.source_url), None)
    if not raw and records:
        raw = records[0]
    if not raw:
        return post.snippet or "", []
    return str(raw.get("body", "") or ""), raw.get("comments") or []


# ── Helpers for fetched data source ──────────────────────────────────

def _count_fetched_items(project_id: int, session, job_id: str = None, job_id_list: list[str] = None) -> int:
    """Count total fetched items across jobs for a project (or specific jobs)."""
    if job_id_list:
        jobs = [session.query(ScrapeJob).get(jid) for jid in job_id_list]
        jobs = [j for j in jobs if j and j.project_id == project_id]
    elif job_id:
        jobs = [session.query(ScrapeJob).get(job_id)]
        jobs = [j for j in jobs if j and j.project_id == project_id]
    else:
        jobs = session.query(ScrapeJob).filter_by(project_id=project_id).all()
    total = 0
    for job in jobs:
        fp = staging_path(job.id, project_id) / "fetched.jsonl"
        if fp.exists():
            with open(fp, "r", encoding="utf-8") as f:
                total += sum(1 for line in f if line.strip())
    return total


def _load_fetched_items(project_id: int, session, job_id: str = None, job_id_list: list[str] = None) -> list[dict]:
    """Load fetched items from staging for jobs in a project (or specific jobs).
    Returns list of dicts with url, title, body, subreddit, etc."""
    if job_id_list:
        jobs = [session.query(ScrapeJob).get(jid) for jid in job_id_list]
        jobs = [j for j in jobs if j and j.project_id == project_id]
    elif job_id:
        jobs = [session.query(ScrapeJob).get(job_id)]
        jobs = [j for j in jobs if j and j.project_id == project_id]
    else:
        jobs = session.query(ScrapeJob).filter_by(project_id=project_id).all()
    items = []
    seen_urls = set()
    for job in jobs:
        fp = staging_path(job.id, project_id) / "fetched.jsonl"
        if not fp.exists():
            continue
        for rec in read_jsonl(fp):
            url = rec.get("url", "")
            if url and url not in seen_urls:
                seen_urls.add(url)
                items.append(rec)
    return items


def _enrich_fetched_results(items: list[dict], project_id: int) -> list[dict]:
    """Enrich tag result items (fetched-source) with title/subreddit from staging."""
    urls_needed = {it["source_url"] for it in items if it["source_url"] and not it["title"]}
    if not urls_needed:
        return items
    # Build url -> record lookup from fetched data
    session = get_session()
    jobs = session.query(ScrapeJob).filter_by(project_id=project_id).all()
    session.close()
    url_info: dict[str, dict] = {}
    for job in jobs:
        fp = staging_path(job.id, project_id) / "fetched.jsonl"
        if not fp.exists():
            continue
        for rec in read_jsonl(fp):
            url = rec.get("url", "")
            if url in urls_needed:
                url_info[url] = rec
                urls_needed.discard(url)
            if not urls_needed:
                break
        if not urls_needed:
            break
    for it in items:
        info = url_info.get(it["source_url"])
        if info:
            it["title"] = info.get("title", "")
            it["subreddit"] = info.get("subreddit", "")
    return items


# ── Detached tagging ─────────────────────────────────────────────────

@router.post("/{project_id}/{tag_id}/run-detached")
def run_tag_detached(project_id: int, tag_id: int, mode: str = "full", job_ids: str = "", max_workers: int = 8):
    """Launch tagging in a separate console window that survives tool restarts."""
    import subprocess, sys
    from pathlib import Path

    session = get_session()
    td = session.query(TagDefinition).filter_by(id=tag_id, project_id=project_id).first()
    if not td:
        session.close()
        raise HTTPException(404, "Tag not found")
    session.close()

    project_root = Path(__file__).resolve().parents[3]
    python = sys.executable
    script = str(project_root / "run_tag.py")
    cmd = [python, script, str(project_id), str(tag_id)]
    if mode == "continue":
        cmd.append("--continue")
    if job_ids:
        cmd.extend(["--job-ids", job_ids])
    if max_workers != 8:
        cmd.extend(["--max-workers", str(max_workers)])

    creation_flags = 0
    if sys.platform == "win32":
        creation_flags = subprocess.CREATE_NEW_CONSOLE
    subprocess.Popen(cmd, cwd=str(project_root), creationflags=creation_flags)

    return {"detail": f"Detached tagging ({mode}) launched for tag {tag_id} (project {project_id})"}


# ── Transfer fetched tags to combined ────────────────────────────────

@router.post("/{project_id}/{tag_id}/transfer-to-combined")
def transfer_to_combined(project_id: int, tag_id: int):
    """Transfer fetched-source tag results to combined (RawPost) data.
    - Fully-fetched threads: reuse existing tag result
    - Threads with more content in combined: re-run LLM/keyword"""
    session = get_session()
    td = session.query(TagDefinition).filter_by(id=tag_id, project_id=project_id).first()
    if not td:
        session.close()
        raise HTTPException(404, "Tag not found")
    if (td.data_source or "combined") != "fetched":
        session.close()
        raise HTTPException(400, "Tag is not fetched-source. Nothing to transfer.")

    # Count existing fetched tag results
    existing_count = session.query(ThreadTag).filter_by(tag_definition_id=tag_id).count()
    if existing_count == 0:
        session.close()
        raise HTTPException(400, "No tag results to transfer. Run the tag first.")

    # Count combined threads
    job_ids = [j.id for j in session.query(ScrapeJob).filter_by(project_id=project_id).all()]
    combined_count = session.query(RawPost).filter(RawPost.scrape_job_id.in_(job_ids)).count() if job_ids else 0
    if combined_count == 0:
        session.close()
        raise HTTPException(400, "No combined threads. Run the combine phase first.")
    session.close()

    _tag_progress[tag_id] = {"state": "running", "done": 0, "total": combined_count, "matched": 0, "errors": 0}

    bg = BgThread(target=_transfer_to_combined_bg, args=(project_id, tag_id), daemon=True)
    bg.start()
    return {"detail": "started", "total": combined_count}


def _transfer_to_combined_bg(project_id: int, tag_id: int):
    """Background: transfer fetched tag results → combined ThreadTag rows."""
    try:
        session = get_session()
        td = session.query(TagDefinition).get(tag_id)
        if not td:
            _tag_progress[tag_id]["state"] = "failed"
            session.close()
            return

        # Load existing fetched-source results keyed by source_url
        fetched_tags = session.query(ThreadTag).filter_by(tag_definition_id=tag_id).all()
        fetched_map = {}  # source_url -> ThreadTag
        for ft in fetched_tags:
            if ft.source_url:
                fetched_map[ft.source_url] = ft

        # Load fetched items to check full_fetched status
        fetched_items = _load_fetched_items(project_id, session)
        fetched_status = {}  # url -> bool (full_fetched)
        for it in fetched_items:
            fetched_status[it.get("url", "")] = bool(it.get("full_fetched"))

        # Get all combined posts
        job_ids = [j.id for j in session.query(ScrapeJob).filter_by(project_id=project_id).all()]
        posts = session.query(RawPost).filter(RawPost.scrape_job_id.in_(job_ids)).all() if job_ids else []

        _tag_progress[tag_id]["total"] = len(posts)

        # Create a new "combined" version of this tag
        # We'll create new ThreadTag rows pointing to raw_post_id
        # First, delete any purely-combined tags if this was previously transferred
        # (keep fetched-source ones intact)
        session.query(ThreadTag).filter(
            ThreadTag.tag_definition_id == tag_id,
            ThreadTag.raw_post_id.isnot(None),
            ThreadTag.source_url == "",
        ).delete(synchronize_session=False)
        session.commit()

        # Split posts into reuse vs re-run
        reuse_posts = []
        rerun_posts = []
        for post in posts:
            url = post.source_url
            ft = fetched_map.get(url)
            if ft and fetched_status.get(url):
                # Fully fetched → reuse tag result
                reuse_posts.append((post, ft))
            else:
                # Not fetched, or not fully fetched → re-run
                rerun_posts.append(post)

        logger.info(f"Transfer tag {tag_id}: {len(reuse_posts)} reuse, {len(rerun_posts)} re-run")

        # Reuse: copy matched/score/reason from fetched tag
        for i, (post, ft) in enumerate(reuse_posts):
            tt = ThreadTag(
                raw_post_id=post.id,
                tag_definition_id=tag_id,
                matched=ft.matched,
                score=ft.score,
                reason=ft.reason,
            )
            session.add(tt)
            if ft.matched:
                _tag_progress[tag_id]["matched"] += 1
            _tag_progress[tag_id]["done"] = i + 1
            if (i + 1) % 200 == 0:
                session.commit()
        session.commit()

        # Re-run: apply keyword or LLM tagging on combined posts
        if rerun_posts:
            if td.method == "keyword":
                _run_keyword_tagging(session, td, rerun_posts, "combined",
                                     progress_offset=len(reuse_posts))
            else:
                _run_llm_tagging(session, td, rerun_posts, "combined",
                                 progress_offset=len(reuse_posts))

        session.close()
        _tag_progress[tag_id]["state"] = "done"
    except Exception:
        logger.exception(f"Transfer-to-combined failed for tag {tag_id}")
        _tag_progress[tag_id]["state"] = "failed"
        _tag_progress[tag_id]["errors"] += 1
