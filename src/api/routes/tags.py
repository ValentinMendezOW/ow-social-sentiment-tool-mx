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

logger = logging.getLogger(__name__)
router = APIRouter()


# ── Request / response schemas ───────────────────────────────────────

class TagDefCreate(BaseModel):
    name: str
    method: str = "llm"        # "llm" or "keyword"
    config: str = ""           # prompt (llm) or JSON keyword list (keyword)
    model: str = "gpt-4.1-nano"

class TagDefUpdate(BaseModel):
    name: Optional[str] = None
    method: Optional[str] = None
    config: Optional[str] = None
    model: Optional[str] = None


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
            "model": td.model,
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
        model=body.model,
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
    if body.model is not None:
        td.model = body.model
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
_tag_progress: dict = {}  # tag_id -> {state, done, total, matched, errors}


@router.post("/{project_id}/{tag_id}/run")
def run_tag(project_id: int, tag_id: int):
    """Run (or re-run) tagging for a specific tag definition against all project threads."""
    session = get_session()
    td = session.query(TagDefinition).filter_by(id=tag_id, project_id=project_id).first()
    if not td:
        session.close()
        raise HTTPException(404, "Tag not found")

    # Count threads
    job_ids = [j.id for j in session.query(ScrapeJob).filter_by(project_id=project_id).all()]
    total = session.query(RawPost).filter(RawPost.scrape_job_id.in_(job_ids)).count() if job_ids else 0
    session.close()

    if total == 0:
        raise HTTPException(400, "No threads to tag. Fetch data first.")

    _tag_progress[tag_id] = {"state": "running", "done": 0, "total": total, "matched": 0, "errors": 0}

    bg = BgThread(target=_run_tagging_bg, args=(project_id, tag_id), daemon=True)
    bg.start()
    return {"detail": "started", "total": total}


@router.get("/{project_id}/{tag_id}/progress")
def tag_progress(project_id: int, tag_id: int):
    return _tag_progress.get(tag_id, {"state": "idle", "done": 0, "total": 0, "matched": 0, "errors": 0})


@router.get("/{project_id}/{tag_id}/results")
def tag_results(project_id: int, tag_id: int, page: int = 1, page_size: int = 50,
                filter: str = "all"):
    """Get tagging results for a specific tag.  filter: all | matched | unmatched"""
    session = get_session()
    q = session.query(ThreadTag, RawPost).join(RawPost, ThreadTag.raw_post_id == RawPost.id).filter(
        ThreadTag.tag_definition_id == tag_id
    )
    if filter == "matched":
        q = q.filter(ThreadTag.matched == True)
    elif filter == "unmatched":
        q = q.filter(ThreadTag.matched == False)
    total = q.count()
    rows = q.order_by(ThreadTag.score.desc()).offset((page - 1) * page_size).limit(page_size).all()
    items = []
    for tt, rp in rows:
        items.append({
            "raw_post_id": rp.id,
            "title": rp.title,
            "source_url": rp.source_url,
            "subreddit": rp.subreddit,
            "matched": tt.matched,
            "score": tt.score,
            "reason": tt.reason,
            "tagged_at": str(tt.tagged_at),
        })
    session.close()
    return {"items": items, "total": total, "page": page, "page_size": page_size}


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

def _run_tagging_bg(project_id: int, tag_id: int):
    """Execute tagging in background thread."""
    try:
        session = get_session()
        td = session.query(TagDefinition).get(tag_id)
        if not td:
            _tag_progress[tag_id] = {"state": "failed", "done": 0, "total": 0, "matched": 0, "errors": 0}
            session.close()
            return

        # Get all threads for this project
        job_ids = [j.id for j in session.query(ScrapeJob).filter_by(project_id=project_id).all()]
        posts = session.query(RawPost).filter(RawPost.scrape_job_id.in_(job_ids)).all() if job_ids else []

        # Delete existing tags for this definition (re-run)
        session.query(ThreadTag).filter_by(tag_definition_id=tag_id).delete()
        session.commit()

        _tag_progress[tag_id]["total"] = len(posts)

        if td.method == "keyword":
            _run_keyword_tagging(session, td, posts)
        else:
            _run_llm_tagging(session, td, posts)

        session.close()
        _tag_progress[tag_id]["state"] = "done"
    except Exception as e:
        logger.exception(f"Tagging failed for tag {tag_id}")
        _tag_progress[tag_id]["state"] = "failed"
        _tag_progress[tag_id]["errors"] += 1


def _run_keyword_tagging(session, td: TagDefinition, posts: list):
    """Tag threads by keyword/phrase matching."""
    try:
        keywords = json_mod.loads(td.config) if td.config else []
    except json_mod.JSONDecodeError:
        keywords = [k.strip() for k in td.config.split(",") if k.strip()]

    patterns = [re.compile(re.escape(kw), re.IGNORECASE) for kw in keywords if kw]

    for i, post in enumerate(posts):
        text = f"{post.title} {post.snippet}"
        matched_kws = []
        for kw, pat in zip(keywords, patterns):
            if pat.search(text):
                matched_kws.append(kw)

        tt = ThreadTag(
            raw_post_id=post.id,
            tag_definition_id=td.id,
            matched=len(matched_kws) > 0,
            score=len(matched_kws) / max(len(keywords), 1),
            reason=", ".join(matched_kws) if matched_kws else "",
        )
        session.add(tt)

        _tag_progress[td.id]["done"] = i + 1
        if matched_kws:
            _tag_progress[td.id]["matched"] += 1

        if (i + 1) % 100 == 0:
            session.commit()

    session.commit()


def _run_llm_tagging(session, td: TagDefinition, posts: list):
    """Tag threads using LLM classification."""
    from ...llm.gpt_tools import get_client, parallel_run_gpt, parse_json_string
    from ...llm import gpt_config

    MODEL_MAP = {
        "gpt-4.1": "azure_api",
        "gpt-4.1-mini": "azure_api_mini",
        "gpt-4.1-nano": "azure_api_nano",
        "gpt-5-mini": "azure_api_5_mini",
        "gpt-5.1": "azure_api_5",
    }
    config_attr = MODEL_MAP.get(td.model, "azure_api_nano")
    api_config = getattr(gpt_config, config_attr)
    client = get_client(api_config)
    model = api_config["deployment"]

    system_prompt = (
        f"{td.config}\n\n"
        "Respond with JSON: {\"match\": true/false, \"score\": 0.0-1.0, \"reason\": \"brief explanation\"}"
    )

    # Process in batches to show progress and avoid memory issues
    BATCH = 50
    for batch_start in range(0, len(posts), BATCH):
        batch = posts[batch_start:batch_start + BATCH]
        messages_list = []
        for post in batch:
            user_text = f"Title: {post.title}\n"
            if post.snippet:
                user_text += f"Body: {post.snippet}\n"
            user_text += f"Subreddit: {post.subreddit}"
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
                _tag_progress[td.id]["errors"] += 1

            tt = ThreadTag(
                raw_post_id=post.id,
                tag_definition_id=td.id,
                matched=is_match,
                score=score,
                reason=reason,
            )
            session.add(tt)

            if is_match:
                _tag_progress[td.id]["matched"] += 1

        session.commit()
        _tag_progress[td.id]["done"] = min(batch_start + len(batch), len(posts))
