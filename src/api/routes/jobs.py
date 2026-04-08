"""
Scraping job management routes.
"""
import json as json_mod
import logging
import uuid
import asyncio
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional
from fastapi import APIRouter, Query, BackgroundTasks, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from ...db.models import get_session, ScrapeJob
from ...db.store import read_manifest, reset_staging, staging_path, read_jsonl, write_jsonl, DATA_DIR

router = APIRouter()
logger = logging.getLogger(__name__)


def _job_log_path(job_id: str) -> Path:
    """Return the log file path for a specific job."""
    return staging_path(job_id) / "job.log"


def _get_job_logger(job_id: str) -> logging.Logger:
    """Create a logger that writes to both console and a per-job log file.
    Also attaches the file handler to scraping/analysis loggers so their
    output appears in the per-job log viewer."""
    log_path = _job_log_path(job_id)
    fh = logging.FileHandler(log_path, encoding="utf-8")
    fh.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s", datefmt="%H:%M:%S"))
    fh.set_name(f"job_{job_id[:8]}")  # tag so we can find and remove it later

    job_logger = logging.getLogger(f"job.{job_id[:8]}")
    job_logger.setLevel(logging.INFO)
    if not any(getattr(h, 'name', '') == f"job_{job_id[:8]}" for h in job_logger.handlers):
        job_logger.addHandler(fh)

    # Attach same file handler to scraping and analysis loggers
    for ns in ("src.scraping", "src.analysis", "src.llm"):
        ns_logger = logging.getLogger(ns)
        if not any(getattr(h, 'name', '') == f"job_{job_id[:8]}" for h in ns_logger.handlers):
            ns_logger.addHandler(fh)

    return job_logger


def _cleanup_job_logger(job_id: str):
    """Remove per-job file handlers from all loggers after task completes."""
    tag = f"job_{job_id[:8]}"
    for name in (f"job.{job_id[:8]}", "src.scraping", "src.analysis", "src.llm"):
        lgr = logging.getLogger(name)
        for h in lgr.handlers[:]:
            if getattr(h, 'name', '') == tag:
                h.close()
                lgr.removeHandler(h)


def _update_job_db(job_id: str, **fields):
    """Update ScrapeJob fields using a fresh session (avoids stale-session issues)."""
    session = get_session()
    try:
        job = session.query(ScrapeJob).get(job_id)
        if job:
            for k, v in fields.items():
                setattr(job, k, v)
            session.commit()
    except Exception as e:
        logger.error(f"DB update failed for {job_id}: {e}")
        session.rollback()
    finally:
        session.close()


def _manifest_overlay(job_dict: dict, manifest: dict) -> dict:
    """Overlay manifest data onto a job dict for more accurate real-time status."""
    if not manifest:
        return job_dict
    # Manifest is the source of truth for progress during active phases
    m_status = manifest.get("status", "")
    m_phase = manifest.get("phase", "")
    db_status = job_dict.get("status", "")
    # If manifest shows more progress than DB, use manifest values
    phase_order = {"discover": 0, "preview": 1, "filter": 2, "review": 3, "scrape": 4, "done": 5}
    if phase_order.get(m_phase, -1) > phase_order.get(job_dict.get("phase", ""), -1) or db_status == "pending":
        job_dict["status"] = m_status
        job_dict["phase"] = m_phase
    job_dict["total_discovered"] = max(job_dict.get("total_discovered", 0), manifest.get("total_discovered", 0))
    job_dict["total_fetched"] = max(job_dict.get("total_fetched", 0), manifest.get("total_previewed", 0))
    job_dict["total_relevant"] = max(job_dict.get("total_relevant", 0), manifest.get("total_relevant", 0))
    job_dict["total_scraped"] = max(job_dict.get("total_scraped", 0), manifest.get("total_scraped", 0))
    if manifest.get("error") and not job_dict.get("error_message"):
        job_dict["error_message"] = manifest["error"]
    return job_dict


class JobCreate(BaseModel):
    project_id: Optional[int] = None
    source_type: str = "reddit"
    source_subtype: str = "subreddit"  # subreddit, search
    config: dict = Field(default_factory=dict)
    # config may contain: subreddit, subreddits, search_query, search_queries,
    # max_pages, sort, relevance_prompt, filter_keywords


class JobOut(BaseModel):
    id: str
    project_id: Optional[int]
    source_type: str
    source_subtype: str
    status: str
    phase: str
    total_discovered: int
    total_fetched: int = 0
    total_relevant: int
    total_scraped: int
    error_message: str
    config: dict = Field(default_factory=dict)
    created_at: Optional[str] = None


class ReviewItem(BaseModel):
    url: str
    title: str
    snippet: str = ""
    body: str = ""
    top_comments: list[str] = []
    relevant: bool = False
    relevance_score: float = 0.0
    reason: str = ""
    user_override: Optional[bool] = None


class ApproveRequest(BaseModel):
    """Per-item approval/rejection overrides."""
    overrides: dict[str, bool] = Field(
        default_factory=dict,
        description="Mapping of URL -> True (approve) / False (reject)"
    )


@router.get("", response_model=list[JobOut])
def list_jobs(project_id: Optional[int] = Query(None)):
    session = get_session()
    q = session.query(ScrapeJob)
    if project_id:
        q = q.filter(ScrapeJob.project_id == project_id)
    jobs = q.order_by(ScrapeJob.created_at.desc()).all()
    result = []
    for j in jobs:
        d = dict(
            id=j.id, project_id=j.project_id, source_type=j.source_type,
            source_subtype=j.source_subtype, status=j.status, phase=j.phase,
            total_discovered=j.total_discovered, total_fetched=0,
            total_relevant=j.total_relevant,
            total_scraped=j.total_scraped, error_message=j.error_message or "",
            config=json_mod.loads(j.source_config) if j.source_config else {},
            created_at=str(j.created_at) if j.created_at else None,
        )
        manifest = read_manifest(j.id)
        d = _manifest_overlay(d, manifest)
        result.append(JobOut(**d))
    session.close()
    return result


@router.post("", response_model=JobOut)
def create_job(data: JobCreate, background_tasks: BackgroundTasks):
    """Create a new scraping job and start discovery in the background."""
    job_id = str(uuid.uuid4())
    session = get_session()
    job = ScrapeJob(
        id=job_id,
        project_id=data.project_id,
        source_type=data.source_type,
        source_subtype=data.source_subtype,
        source_config=json_mod.dumps(data.config),
        status="pending",
        phase="discover",
    )
    session.add(job)
    session.commit()

    result = JobOut(
        id=job.id, project_id=job.project_id, source_type=job.source_type,
        source_subtype=job.source_subtype, status=job.status, phase=job.phase,
        total_discovered=0, total_relevant=0, total_scraped=0, error_message="",
        config=data.config,
        created_at=str(job.created_at) if job.created_at else None,
    )
    session.close()

    # Start discovery in background
    background_tasks.add_task(_run_discover, job_id, data.source_type, data.config)
    return result


# -------------------------------------------------------
# Analysis runs — MUST be before /{job_id} catch-all
# -------------------------------------------------------

@router.get("/analysis-runs")
def list_analysis_runs(project_id: int = Query(...)):
    """List all analysis runs for a project, newest first."""
    from ...db.models import AnalysisRun
    session = get_session()
    try:
        runs = (
            session.query(AnalysisRun)
            .filter_by(project_id=project_id)
            .order_by(AnalysisRun.id.desc())
            .all()
        )
        import json as json_std
        return [
            {
                "id": r.id,
                "name": r.name,
                "status": r.status,
                "steps": json_std.loads(r.steps) if r.steps else [],
                "started_at": str(r.started_at) if r.started_at else None,
                "completed_at": str(r.completed_at) if r.completed_at else None,
                "error_detail": r.error_detail or "",
            }
            for r in runs
        ]
    finally:
        session.close()


@router.get("/analysis-runs/{run_id}")
def get_analysis_run(run_id: int):
    """Get details of a specific analysis run including config snapshot."""
    from ...db.models import AnalysisRun
    session = get_session()
    try:
        r = session.query(AnalysisRun).get(run_id)
        if not r:
            return {"detail": "Run not found"}
        import json as json_std
        return {
            "id": r.id,
            "project_id": r.project_id,
            "name": r.name,
            "status": r.status,
            "steps": json_std.loads(r.steps) if r.steps else [],
            "config_snapshot": json_std.loads(r.config_snapshot) if r.config_snapshot else {},
            "topic_snapshot": json_std.loads(r.topic_snapshot) if r.topic_snapshot else [],
            "started_at": str(r.started_at) if r.started_at else None,
            "completed_at": str(r.completed_at) if r.completed_at else None,
            "error_detail": r.error_detail or "",
        }
    finally:
        session.close()


@router.delete("/analysis-runs/{run_id}")
def delete_analysis_run(run_id: int):
    """Delete an analysis run and all its associated results."""
    from ...db.models import AnalysisRun, PostAnalysis, PostTopic, Keyword, PostEntity
    session = get_session()
    try:
        r = session.query(AnalysisRun).get(run_id)
        if not r:
            return {"detail": "Run not found"}
        # Delete associated result rows
        session.query(PostAnalysis).filter_by(analysis_run_id=run_id).delete()
        session.query(PostTopic).filter_by(analysis_run_id=run_id).delete()
        session.query(Keyword).filter_by(analysis_run_id=run_id).delete()
        session.query(PostEntity).filter_by(analysis_run_id=run_id).delete()
        session.delete(r)
        session.commit()
        # Clean up summary files
        import shutil
        summary_dir = DATA_DIR / "summaries" / str(r.project_id) / f"run_{run_id}"
        if summary_dir.exists():
            shutil.rmtree(summary_dir, ignore_errors=True)
        return {"detail": "Run deleted", "run_id": run_id}
    finally:
        session.close()


@router.get("/{job_id}", response_model=JobOut)
def get_job(job_id: str):
    session = get_session()
    job = session.query(ScrapeJob).get(job_id)
    if not job:
        manifest = read_manifest(job_id)
        if manifest:
            session.close()
            return JobOut(
                id=job_id, project_id=None, source_type=manifest.get("source_type", ""),
                source_subtype=manifest.get("source_subtype", ""),
                status=manifest.get("status", "unknown"), phase=manifest.get("phase", ""),
                total_discovered=manifest.get("total_discovered", 0),
                total_fetched=manifest.get("total_previewed", 0),
                total_relevant=manifest.get("total_relevant", 0),
                total_scraped=manifest.get("total_scraped", 0),
                error_message=manifest.get("error", ""),
            )
        session.close()
        raise HTTPException(status_code=404, detail="Job not found")

    d = dict(
        id=job.id, project_id=job.project_id, source_type=job.source_type,
        source_subtype=job.source_subtype, status=job.status, phase=job.phase,
        total_discovered=job.total_discovered, total_fetched=0,
        total_relevant=job.total_relevant,
        total_scraped=job.total_scraped, error_message=job.error_message or "",
        config=json_mod.loads(job.source_config) if job.source_config else {},
        created_at=str(job.created_at) if job.created_at else None,
    )
    session.close()
    manifest = read_manifest(job_id)
    d = _manifest_overlay(d, manifest)
    return JobOut(**d)


@router.post("/{job_id}/reset")
def reset_job(job_id: str):
    """Reset a job's staging area to start over."""
    reset_staging(job_id)
    session = get_session()
    job = session.query(ScrapeJob).get(job_id)
    if job:
        job.status = "pending"
        job.phase = "discover"
        job.total_discovered = 0
        job.total_relevant = 0
        job.total_scraped = 0
        job.error_message = ""
        session.commit()
    session.close()
    return {"detail": "reset"}


@router.post("/{job_id}/cancel")
def cancel_job_endpoint(job_id: str):
    """Cancel a running job. The job saves its progress and stops."""
    from ...scraping.base import cancel_job as signal_cancel
    signal_cancel(job_id)
    return {"detail": "cancel signal sent"}


# -------------------------------------------------------
# Patch job config (e.g. update topics/aspects before filter)
# -------------------------------------------------------
class JobConfigPatch(BaseModel):
    config: dict = Field(default_factory=dict)

@router.patch("/{job_id}/config")
def patch_job_config(job_id: str, data: JobConfigPatch):
    """Update a job's config (merge). Useful to change topics/aspects before filtering."""
    session = get_session()
    job = session.query(ScrapeJob).get(job_id)
    if not job:
        session.close()
        raise HTTPException(status_code=404, detail="Job not found")
    current = json_mod.loads(job.source_config) if job.source_config else {}
    current.update(data.config)
    job.source_config = json_mod.dumps(current)
    session.commit()
    session.close()
    return {"detail": "config updated", "config": current}


# -------------------------------------------------------
# Fork a job (reuse discovered/previewed data with different filter criteria)
# -------------------------------------------------------
class ForkRequest(BaseModel):
    filter_topics: list[str] = Field(default_factory=list)
    config_overrides: dict = Field(default_factory=dict)

@router.post("/{job_id}/fork", response_model=JobOut)
def fork_job(job_id: str, data: ForkRequest):
    """
    Fork an existing job: create a new job sharing the same discovered.jsonl
    (and previewed data). The new job starts at the 'preview' or 'filter' phase
    with optionally different topic/aspect criteria.
    """
    import shutil

    session = get_session()
    parent = session.query(ScrapeJob).get(job_id)
    if not parent:
        session.close()
        raise HTTPException(status_code=404, detail="Parent job not found")

    # Only allow forking from jobs that have completed discovery
    parent_manifest = read_manifest(job_id)
    if not parent_manifest or parent_manifest.get("total_discovered", 0) == 0:
        session.close()
        raise HTTPException(status_code=400, detail="Parent job has no discovered threads to fork from")

    # Build new config: parent config + overrides + filter_topics
    parent_config = json_mod.loads(parent.source_config) if parent.source_config else {}
    new_config = {**parent_config, **data.config_overrides}
    if data.filter_topics:
        new_config["filter_topics"] = data.filter_topics

    new_id = str(uuid.uuid4())
    new_job = ScrapeJob(
        id=new_id,
        project_id=parent.project_id,
        source_type=parent.source_type,
        source_subtype=parent.source_subtype,
        source_config=json_mod.dumps(new_config),
        status="previewed" if parent_manifest.get("phase") not in ("discover",) else "discovered",
        phase="filter" if parent_manifest.get("phase") not in ("discover",) else "preview",
        total_discovered=parent_manifest.get("total_discovered", 0),
    )
    session.add(new_job)
    session.commit()

    # Copy staging files (discovered.jsonl, manifest) — but NOT filtered.jsonl
    parent_staging = staging_path(job_id)
    new_staging = staging_path(new_id)
    new_staging.mkdir(parents=True, exist_ok=True)

    discovered_src = parent_staging / "discovered.jsonl"
    if discovered_src.exists():
        shutil.copy2(discovered_src, new_staging / "discovered.jsonl")

    # Write new manifest pointing at filter phase
    new_manifest = {
        "job_id": new_id,
        "phase": new_job.phase,
        "source_type": parent.source_type,
        "sources": parent_manifest.get("sources", []),
        "config": new_config,
        "status": new_job.status,
        "total_discovered": parent_manifest.get("total_discovered", 0),
        "total_previewed": parent_manifest.get("total_previewed", 0),
        "forked_from": job_id,
    }
    from ...db.store import write_manifest
    write_manifest(new_id, new_manifest)

    result = JobOut(
        id=new_job.id, project_id=new_job.project_id, source_type=new_job.source_type,
        source_subtype=new_job.source_subtype, status=new_job.status, phase=new_job.phase,
        total_discovered=new_job.total_discovered, total_relevant=0, total_scraped=0,
        error_message="",
        config=new_config,
        created_at=str(new_job.created_at) if new_job.created_at else None,
    )
    session.close()
    return result


# -------------------------------------------------------
# Preview phase (fetch first page of each thread)
# -------------------------------------------------------
@router.post("/{job_id}/preview")
def trigger_preview(job_id: str, background_tasks: BackgroundTasks):
    """Trigger the preview phase: fetch first page of each discovered thread."""
    session = get_session()
    job = session.query(ScrapeJob).get(job_id)
    if not job:
        session.close()
        raise HTTPException(status_code=404, detail="Job not found")
    job.status = "previewing"
    job.phase = "preview"
    session.commit()
    session.close()
    background_tasks.add_task(_run_preview, job_id)
    return {"detail": "preview started"}


# -------------------------------------------------------
# Filter phase
# -------------------------------------------------------
@router.post("/{job_id}/filter")
def trigger_filter(job_id: str, background_tasks: BackgroundTasks):
    """Trigger the LLM relevance filter phase."""
    session = get_session()
    job = session.query(ScrapeJob).get(job_id)
    if not job:
        session.close()
        raise HTTPException(status_code=404, detail="Job not found")
    job.status = "filtering"
    job.phase = "filter"
    session.commit()
    project_id = job.project_id
    session.close()
    background_tasks.add_task(_run_filter, job_id, project_id)
    return {"detail": "filter started"}


# -------------------------------------------------------
# Review: return discovered + filter results for user review
# -------------------------------------------------------
@router.get("/{job_id}/review", response_model=list[ReviewItem])
def get_review_items(job_id: str):
    """Get the filtered items for user review/approval."""
    discovered = read_jsonl(staging_path(job_id) / "discovered.jsonl")
    filtered = read_jsonl(staging_path(job_id) / "filtered.jsonl")

    # Build URL -> filter result map
    filter_map = {r["url"]: r for r in filtered}

    items = []
    for d in discovered:
        f = filter_map.get(d["url"], {})
        items.append(ReviewItem(
            url=d["url"],
            title=d.get("title", ""),
            snippet=d.get("snippet", ""),
            body=d.get("body", ""),
            top_comments=d.get("top_comments", []),
            relevant=f.get("relevant", False),
            relevance_score=f.get("relevance_score", 0.0),
            reason=f.get("reason", ""),
            user_override=f.get("user_override"),
        ))
    return items


@router.post("/{job_id}/approve")
def approve_items(job_id: str, data: ApproveRequest):
    """Apply user overrides to filtered items and proceed to scrape phase."""
    filtered_file = staging_path(job_id) / "filtered.jsonl"
    items = read_jsonl(filtered_file)

    if not items:
        raise HTTPException(status_code=400, detail="No filtered items found. Run filter first.")

    # Apply overrides
    approved_count = 0
    for item in items:
        url = item["url"]
        if url in data.overrides:
            item["user_override"] = data.overrides[url]
            item["relevant"] = data.overrides[url]
        if item.get("relevant"):
            approved_count += 1

    write_jsonl(filtered_file, items)

    # Update job status
    session = get_session()
    job = session.query(ScrapeJob).get(job_id)
    if job:
        job.total_relevant = approved_count
        job.status = "approved"
        job.phase = "scrape"
        session.commit()
    session.close()

    return {"detail": "approved", "total_relevant": approved_count}


# -------------------------------------------------------
# Scrape phase
# -------------------------------------------------------
@router.post("/{job_id}/scrape")
def trigger_scrape(job_id: str, background_tasks: BackgroundTasks):
    """Trigger the full scrape phase."""
    session = get_session()
    job = session.query(ScrapeJob).get(job_id)
    if not job:
        session.close()
        raise HTTPException(status_code=404, detail="Job not found")
    job.status = "scraping"
    job.phase = "scrape"
    session.commit()
    session.close()
    background_tasks.add_task(_run_scrape, job_id)
    return {"detail": "scrape started"}


# -------------------------------------------------------
# Run-All: discover → preview → filter → scrape
# -------------------------------------------------------
@router.post("/{job_id}/run-all")
def trigger_run_all(job_id: str, background_tasks: BackgroundTasks):
    """Run discover → preview → filter → scrape in sequence (no review pause)."""
    session = get_session()
    job = session.query(ScrapeJob).get(job_id)
    if not job:
        session.close()
        raise HTTPException(status_code=404, detail="Job not found")
    job.status = "running"
    job.phase = "discover"
    session.commit()
    project_id = job.project_id
    config_str = job.source_config
    source_type = job.source_type
    session.close()

    import json
    config = json.loads(config_str) if config_str else {}
    background_tasks.add_task(_run_full_pipeline, job_id, source_type, config, project_id)
    return {"detail": "full pipeline started"}


# -------------------------------------------------------
# Analysis
# -------------------------------------------------------
class AnalysisRequest(BaseModel):
    project_id: int
    steps: list[str] = Field(default_factory=lambda: ["sentiment", "keywords", "topics", "summarize"])
    resume: bool = False
    run_name: str = ""
    use_llm_topics: bool = True  # Whether to run LLM topic discovery


@router.post("/analyze")
def trigger_analysis(data: AnalysisRequest, background_tasks: BackgroundTasks):
    """Trigger analysis pipeline steps for a project. Creates a new AnalysisRun snapshot."""
    from ...db.models import AnalysisRun, Project, Topic
    import json as json_std

    # Create AnalysisRun record
    session = get_session()
    project = session.query(Project).get(data.project_id)
    if not project:
        session.close()
        return {"detail": "Project not found"}

    # Build config snapshot
    config_snap = {
        "target_company": project.target_company or "",
        "target_aliases": project.get_target_aliases(),
        "competitors": project.get_competitors(),
        "competitor_aliases": project.get_competitor_aliases(),
        "aspect_categories": project.get_aspect_categories(),
        "analysis_guidance": project.analysis_guidance or "",
    }

    # Build topic snapshot
    topics = session.query(Topic).filter_by(project_id=data.project_id).all()
    topic_snap = [
        {"id": t.id, "name": t.name, "source": t.source, "rules_json": t.rules_json, "group_name": t.group_name}
        for t in topics
    ]

    # Auto-generate run name if not provided
    run_count = session.query(AnalysisRun).filter_by(project_id=data.project_id).count()
    run_name = data.run_name or f"Run #{run_count + 1}"

    log_file = DATA_DIR / "logs" / f"analysis_{data.project_id}.log"
    log_file.parent.mkdir(parents=True, exist_ok=True)

    run = AnalysisRun(
        project_id=data.project_id,
        name=run_name,
        status="pending",
        steps=json_std.dumps(data.steps),
        config_snapshot=json_std.dumps(config_snap),
        topic_snapshot=json_std.dumps(topic_snap),
        log_file=str(log_file),
    )
    session.add(run)
    session.commit()
    run_id = run.id
    session.close()

    # Clear log for fresh run
    if not data.resume and log_file.exists():
        log_file.write_text("", encoding="utf-8")

    # Write initial status file for polling
    status_file = DATA_DIR / "logs" / f"analysis_{data.project_id}_status.json"
    status_file.write_text(json_std.dumps({
        "step": None, "state": "starting", "steps": data.steps,
        "completed_steps": [], "run_id": run_id, "run_name": run_name,
    }), encoding="utf-8")

    background_tasks.add_task(_run_analysis, data.project_id, data.steps, run_id, data.use_llm_topics)
    return {"detail": "analysis started", "steps": data.steps, "run_id": run_id, "run_name": run_name}


@router.get("/analysis-logs/{project_id}")
def get_analysis_logs(project_id: int, tail: int = Query(200, ge=1, le=5000)):
    """Return analysis log lines for a project."""
    log_file = DATA_DIR / "logs" / f"analysis_{project_id}.log"
    if not log_file.exists():
        return {"lines": []}
    lines = log_file.read_text(encoding="utf-8").strip().split("\n")
    return {"lines": lines[-tail:] if len(lines) > tail else lines}


@router.get("/analysis-status/{project_id}")
def get_analysis_status(project_id: int):
    """Return current analysis progress for a project."""
    status_file = DATA_DIR / "logs" / f"analysis_{project_id}_status.json"
    if not status_file.exists():
        return {"step": None, "state": "idle", "steps": [], "detail": ""}
    import json
    try:
        return json.loads(status_file.read_text(encoding="utf-8"))
    except Exception:
        return {"step": None, "state": "idle", "steps": [], "detail": ""}


# -------------------------------------------------------
# Data explorer
# -------------------------------------------------------
def _compute_item_stage(url: str, fetched: bool, filter_map: dict, scraped_set: set) -> str:
    """Return per-item pipeline stage: discovered → fetched → irrelevant/relevant → scraped."""
    if url in scraped_set:
        return "scraped"
    f = filter_map.get(url)
    if f is not None:
        return "relevant" if f.get("relevant") else "irrelevant"
    if fetched:
        return "fetched"
    return "discovered"


@router.get("/{job_id}/discovered")
def get_discovered_items(
    job_id: str,
    page: int = Query(1, ge=1),
    per_page: int = Query(20, ge=1, le=100),
    stage: str = Query("all"),  # all|discovered|fetched|relevant|irrelevant|scraped
    q: str = Query("", description="Search in title/body/subreddit"),
    sort_by: str = Query("score", description="score|num_comments|title|subreddit|stage"),
    sort_dir: str = Query("desc", description="asc|desc"),
):
    """Return paginated discovered items with computed pipeline stage."""
    base = staging_path(job_id)
    discovered_file = base / "discovered.jsonl"
    if not discovered_file.exists():
        return {"items": [], "total": 0, "page": page, "per_page": per_page, "stage_counts": {}}

    items = read_jsonl(discovered_file)

    # Build filter & scraped lookup maps
    filter_map = {r["url"]: r for r in read_jsonl(base / "filtered.jsonl")}
    scraped_set = {r["url"] for r in read_jsonl(base / "scraped_urls.jsonl")}

    # Enrich each item with stage
    for it in items:
        it["stage"] = _compute_item_stage(
            it.get("url", ""), it.get("preview_fetched", False), filter_map, scraped_set
        )

    # Stage counts (before filtering, for the UI badges)
    stage_counts = {}
    for it in items:
        stage_counts[it["stage"]] = stage_counts.get(it["stage"], 0) + 1

    # Filter by stage
    if stage != "all":
        items = [it for it in items if it["stage"] == stage]

    # Search filter
    if q:
        q_lower = q.lower()
        items = [
            it for it in items
            if q_lower in (it.get("title") or "").lower()
            or q_lower in (it.get("body") or "").lower()
            or q_lower in (it.get("subreddit") or "").lower()
        ]

    # Sort
    reverse = sort_dir == "desc"
    if sort_by in ("score", "num_comments"):
        items.sort(key=lambda x: x.get(sort_by, 0) or 0, reverse=reverse)
    elif sort_by == "title":
        items.sort(key=lambda x: (x.get("title") or "").lower(), reverse=reverse)
    elif sort_by == "subreddit":
        items.sort(key=lambda x: (x.get("subreddit") or "").lower(), reverse=reverse)
    elif sort_by == "stage":
        order = {"discovered": 0, "fetched": 1, "irrelevant": 2, "relevant": 3, "scraped": 4}
        items.sort(key=lambda x: order.get(x.get("stage", ""), 99), reverse=reverse)

    total = len(items)
    start = (page - 1) * per_page
    page_items = items[start : start + per_page]

    # Build response
    result = []
    for it in page_items:
        f = filter_map.get(it.get("url", ""), {})
        result.append({
            "url": it.get("url", ""),
            "title": it.get("title", ""),
            "snippet": (it.get("body") or it.get("snippet") or "")[:300],
            "body": it.get("body", ""),
            "top_comments": it.get("top_comments", []),
            "score": it.get("score", 0),
            "num_comments": it.get("num_comments", 0),
            "subreddit": it.get("subreddit", ""),
            "source_created_date": it.get("source_created_date"),
            "preview_fetched": it.get("preview_fetched", False),
            "stage": it["stage"],
            "relevance_score": f.get("relevance_score"),
            "relevance_reason": f.get("reason"),
        })

    return {"items": result, "total": total, "page": page, "per_page": per_page, "stage_counts": stage_counts}


# -------------------------------------------------------
# Log streaming
# -------------------------------------------------------
@router.get("/{job_id}/logs")
def get_job_logs(job_id: str, tail: int = Query(100, ge=1, le=5000)):
    """Return the last N lines of the job log file."""
    log_file = _job_log_path(job_id)
    if not log_file.exists():
        return {"lines": [], "total": 0}
    lines = log_file.read_text(encoding="utf-8", errors="replace").splitlines()
    return {"lines": lines[-tail:], "total": len(lines)}


@router.get("/{job_id}/logs/stream")
async def stream_job_logs(job_id: str):
    """SSE endpoint that streams log lines in real-time."""
    log_file = _job_log_path(job_id)

    async def event_generator():
        offset = 0
        idle_count = 0
        while True:
            if log_file.exists():
                with open(log_file, "r", encoding="utf-8", errors="replace") as f:
                    f.seek(offset)
                    new_data = f.read()
                    new_offset = f.tell()
                if new_data:
                    offset = new_offset
                    idle_count = 0
                    for line in new_data.splitlines():
                        yield f"data: {line}\n\n"
                else:
                    idle_count += 1
            else:
                idle_count += 1
            # Check if job is done
            if idle_count > 0 and idle_count % 10 == 0:
                manifest = read_manifest(job_id)
                status = manifest.get("status", "") if manifest else ""
                if status in ("done", "failed", "discovered", "previewed", "filtered", "approved"):
                    # Send final status and close
                    yield f"data: [JOB {status.upper()}]\n\n"
                    break
            if idle_count > 300:  # 5 min timeout
                yield f"data: [STREAM TIMEOUT]\n\n"
                break
            await asyncio.sleep(1)

    return StreamingResponse(event_generator(), media_type="text/event-stream")


# -------------------------------------------------------
# Background task implementations
# -------------------------------------------------------
def _load_job_config(job_id: str) -> dict:
    """Load config from the DB for a given job."""
    session = get_session()
    try:
        job = session.query(ScrapeJob).get(job_id)
        return json_mod.loads(job.source_config) if job and job.source_config else {}
    finally:
        session.close()


def _run_discover(job_id: str, source_type: str, config: dict):
    """Background task: run discovery phase."""
    from ...scraping.base import get_cancel_event, clear_cancel_event, CancelledError
    jlog = _get_job_logger(job_id)
    jlog.info(f"Starting discovery: {source_type}")
    _update_job_db(job_id, status="discovering", phase="discover")
    cancel_evt = get_cancel_event(job_id)

    try:
        if source_type == "reddit":
            from ...scraping.reddit import RedditScraper
            scraper = RedditScraper(cancel_event=cancel_evt)
            count = scraper.discover(
                job_id=job_id,
                subreddit=config.get("subreddit", ""),
                search_query=config.get("search_query", ""),
                subreddits=config.get("subreddits", []),
                search_queries=config.get("search_queries", []),
                max_pages=config.get("max_pages", 5),
                sort=config.get("sort", "new"),
                time_filter=config.get("time_filter", "all"),
                min_score=config.get("min_score", 0),
                min_comments=config.get("min_comments", 0),
            )
            jlog.info(f"Discovery complete: {count} threads found")
            _update_job_db(job_id, status="discovered", phase="preview", total_discovered=count)
        else:
            raise ValueError(f"Unsupported source type: {source_type}")
    except CancelledError:
        jlog.info("Discovery cancelled by user")
        _update_job_db(job_id, status="discovered", error_message="Cancelled by user")
    except Exception as e:
        jlog.error(f"Discovery failed: {e}")
        _update_job_db(job_id, status="failed", error_message=str(e))
    finally:
        clear_cancel_event(job_id)
        _cleanup_job_logger(job_id)


def _run_preview(job_id: str):
    """Background task: fetch first page of each thread."""
    from ...scraping.base import get_cancel_event, clear_cancel_event, CancelledError
    jlog = _get_job_logger(job_id)
    jlog.info("Starting fetch phase — downloading full post body and top comments for each thread...")
    _update_job_db(job_id, status="previewing", phase="preview")
    cancel_evt = get_cancel_event(job_id)

    try:
        config = _load_job_config(job_id)
        from ...scraping.reddit import RedditScraper
        workers = config.get("max_workers", 1)
        rate = config.get("rate_limit", 2.5)
        scraper = RedditScraper(rate_limit_seconds=rate, max_workers=workers,
                                cancel_event=cancel_evt)
        previewed = scraper.preview_threads(job_id=job_id, max_comments=config.get("max_comments", 10))
        jlog.info(f"Fetch complete: {previewed} threads fetched")
        _update_job_db(job_id, status="previewed", phase="filter")
    except CancelledError:
        jlog.info("Fetch cancelled by user — progress saved, you can resume later")
        _update_job_db(job_id, status="discovered")
    except Exception as e:
        jlog.error(f"Fetch failed: {e}")
        _update_job_db(job_id, status="failed", error_message=str(e))
    finally:
        clear_cancel_event(job_id)
        _cleanup_job_logger(job_id)


def _run_filter(job_id: str, project_id: int):
    """Background task: run LLM relevance filter."""
    from ...scraping.base import get_cancel_event, clear_cancel_event, CancelledError
    jlog = _get_job_logger(job_id)
    jlog.info("Starting LLM filter phase...")
    _update_job_db(job_id, status="filtering", phase="filter")
    cancel_evt = get_cancel_event(job_id)

    try:
        config = _load_job_config(job_id)
        from ...scraping.reddit import RedditScraper
        scraper = RedditScraper(cancel_event=cancel_evt)
        relevant = scraper.filter_relevant(
            job_id=job_id, project_id=project_id,
            threshold=config.get("relevance_threshold", 0.5),
            extra_topics=config.get("filter_topics", []),
        )
        jlog.info(f"Filter complete: {relevant} relevant threads")
        _update_job_db(job_id, total_relevant=relevant, status="filtered", phase="review")
    except CancelledError:
        jlog.info("Filter cancelled by user")
        _update_job_db(job_id, status="previewed")
    except Exception as e:
        jlog.error(f"Filter failed: {e}")
        _update_job_db(job_id, status="failed", error_message=str(e))
    finally:
        clear_cancel_event(job_id)
        _cleanup_job_logger(job_id)


def _run_scrape(job_id: str):
    """Background task: scrape full content of approved threads."""
    from ...scraping.base import get_cancel_event, clear_cancel_event, CancelledError
    jlog = _get_job_logger(job_id)
    jlog.info("Starting full scrape phase...")
    _update_job_db(job_id, status="scraping", phase="scrape")
    cancel_evt = get_cancel_event(job_id)

    try:
        config = _load_job_config(job_id)
        from ...scraping.reddit import RedditScraper
        workers = config.get("max_workers", 1)
        rate = config.get("rate_limit", 2.5)
        scraper = RedditScraper(rate_limit_seconds=rate, max_workers=workers,
                                cancel_event=cancel_evt)
        scraped = scraper.scrape_full(job_id=job_id)
        jlog.info(f"Scrape complete: {scraped} posts saved to DB")
        _update_job_db(job_id, total_scraped=scraped, status="done", phase="done")
    except CancelledError:
        jlog.info("Scrape cancelled by user — progress saved, you can resume later")
        _update_job_db(job_id, status="filtered")
    except Exception as e:
        jlog.error(f"Scrape failed: {e}")
        _update_job_db(job_id, status="failed", error_message=str(e))
    finally:
        clear_cancel_event(job_id)
        _cleanup_job_logger(job_id)


def _run_full_pipeline(job_id: str, source_type: str, config: dict, project_id: int):
    """Run discover → fetch → filter → scrape sequentially."""
    jlog = _get_job_logger(job_id)
    jlog.info("Starting full pipeline (discover → fetch → filter → scrape)...")

    _run_discover(job_id, source_type, config)
    manifest = read_manifest(job_id)
    if manifest and manifest.get("status") == "error":
        return

    _run_preview(job_id)
    manifest = read_manifest(job_id)
    if manifest and manifest.get("status") == "error":
        return

    _run_filter(job_id, project_id)
    manifest = read_manifest(job_id)
    if manifest and manifest.get("status") == "error":
        return

    _run_scrape(job_id)
    jlog.info("Full pipeline complete.")


def _run_analysis(project_id: int, steps: list[str], run_id: int = None, use_llm_topics: bool = True):
    """Run analysis steps sequentially with per-project logging."""
    import logging
    from ...analysis.sentiment import _build_project_context
    from ...db.models import AnalysisRun

    # Set up per-project analysis log
    log_file = DATA_DIR / "logs" / f"analysis_{project_id}.log"
    log_file.parent.mkdir(parents=True, exist_ok=True)

    alog = logging.getLogger(f"analysis.{project_id}")
    alog.setLevel(logging.DEBUG)
    # Remove old handlers
    for h in alog.handlers[:]:
        alog.removeHandler(h)
    fh = logging.FileHandler(str(log_file), mode="a", encoding="utf-8")
    fh.setLevel(logging.DEBUG)
    fh.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s", datefmt="%H:%M:%S"))
    alog.addHandler(fh)

    # Attach handler to analysis sub-loggers AND set their level so messages emit
    _analysis_namespaces = [
        "src.analysis.sentiment", "src.analysis.comention",
        "src.analysis.topics", "src.analysis.summarization",
        "src.llm.gpt_tools",
    ]
    for ns in _analysis_namespaces:
        sub = logging.getLogger(ns)
        sub.setLevel(logging.DEBUG)
        sub.addHandler(fh)

    # Write status file for progress polling
    status_file = DATA_DIR / "logs" / f"analysis_{project_id}_status.json"
    import json as json_std

    # Load previous status for resume tracking
    prev_status = {}
    if status_file.exists():
        try:
            prev_status = json_std.loads(status_file.read_text(encoding="utf-8"))
        except Exception:
            pass
    completed_steps = list(prev_status.get("completed_steps", []))

    def _write_status(step: str, state: str, detail: str = ""):
        payload = {
            "step": step, "state": state, "detail": detail,
            "steps": steps, "completed_steps": completed_steps,
            "run_id": run_id,
            "timestamp": str(datetime.now(timezone.utc)),
        }
        if state == "done" and step == "all":
            payload["completed_at"] = str(datetime.now(timezone.utc))
        elif prev_status.get("completed_at"):
            payload["completed_at"] = prev_status["completed_at"]
        status_file.write_text(json_std.dumps(payload), encoding="utf-8")

    # Update AnalysisRun status in DB
    def _update_run(status: str, error: str = ""):
        if not run_id:
            return
        s = get_session()
        ar = s.query(AnalysisRun).get(run_id)
        if ar:
            ar.status = status
            if error:
                ar.error_detail = error
            if status == "done":
                ar.completed_at = datetime.now(timezone.utc)
            s.commit()
        s.close()

    try:
        _update_run("running")

        # Build project context for LLM prompts
        session = get_session()
        from ...db.models import Project
        project = session.query(Project).get(project_id)
        aspects = project.get_aspect_categories() if project else []
        ctx = _build_project_context(
            target_company=project.target_company or "",
            target_aliases=project.get_target_aliases() if project else [],
            competitors=project.get_competitors() if project else [],
            competitor_aliases=project.get_competitor_aliases() if project else {},
            guidance=project.analysis_guidance or "" if project else "",
        )
        session.close()

        if "sentiment" in steps:
            _write_status("sentiment", "running")
            alog.info(f"Running sentiment analysis for project {project_id} (run {run_id})...")
            from ...analysis.sentiment import analyze_posts
            analyze_posts(project_id, aspect_categories=aspects, project_context=ctx, analysis_run_id=run_id)
            completed_steps.append("sentiment")
            _write_status("sentiment", "done")
            alog.info("Sentiment analysis complete.")

        if "keywords" in steps:
            _write_status("keywords", "running")
            alog.info("Running keyword extraction...")
            from ...analysis.comention import extract_keywords
            extract_keywords(project_id=project_id, analysis_run_id=run_id)
            completed_steps.append("keywords")
            _write_status("keywords", "done")
            alog.info("Keyword extraction complete.")

        if "topics" in steps:
            _write_status("topics", "running")
            from ...analysis.topics import discover_taxonomy, classify_posts_llm
            if use_llm_topics:
                alog.info(f"Running LLM topic discovery + classification for project {project_id}...")
                discover_taxonomy(project_id, project_context=ctx)
            else:
                alog.info(f"Skipping LLM topic discovery (using manual topics only) for project {project_id}...")
            classify_posts_llm(project_id, project_context=ctx, analysis_run_id=run_id)
            completed_steps.append("topics")
            _write_status("topics", "done")
            alog.info("Topic classification complete.")

        if "summarize" in steps:
            _write_status("summarize", "running")
            alog.info(f"Running summarization for project {project_id}...")
            from ...analysis.summarization import run_full_summarization
            run_full_summarization(project_id, project_context=ctx, analysis_run_id=run_id)
            completed_steps.append("summarize")
            _write_status("summarize", "done")
            alog.info("Summarization complete.")

        _write_status("all", "done", "Analysis pipeline complete.")
        _update_run("done")
        alog.info(f"Analysis pipeline complete for project {project_id} (run {run_id}).")

    except Exception as e:
        alog.error(f"Analysis failed for project {project_id}: {e}")
        _write_status("error", "failed", str(e))
        _update_run("failed", str(e))
    finally:
        # Clean up handlers
        alog.removeHandler(fh)
        for ns in _analysis_namespaces:
            sub = logging.getLogger(ns)
            try:
                sub.removeHandler(fh)
            except Exception:
                pass
        fh.close()
