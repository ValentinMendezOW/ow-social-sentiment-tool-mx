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
from ...db.store import read_manifest, reset_staging, staging_path, read_jsonl, write_jsonl, DATA_DIR, write_manifest

router = APIRouter()
logger = logging.getLogger(__name__)


def _job_project_id(job_id: str) -> int | None:
    """Look up the project_id for a job from the DB."""
    session = get_session()
    try:
        job = session.query(ScrapeJob).get(job_id)
        return job.project_id if job else None
    finally:
        session.close()


def _job_log_path(job_id: str, project_id: int = None) -> Path:
    """Return the log file path for a specific job."""
    return staging_path(job_id, project_id) / "job.log"


def _get_job_logger(job_id: str, project_id: int = None) -> logging.Logger:
    """Create a logger that writes to both console and a per-job log file.
    Also attaches the file handler to scraping/analysis loggers so their
    output appears in the per-job log viewer."""
    log_path = _job_log_path(job_id, project_id)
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


def _normalize_status(status: str) -> str:
    """Map legacy status names to their modern equivalents."""
    return {"previewing": "fetching", "previewed": "fetched"}.get(status, status)


def _normalize_phase(phase: str) -> str:
    """Map legacy phase names to their modern equivalents."""
    return {"preview": "fetch"}.get(phase, phase)


def _manifest_overlay(job_dict: dict, manifest: dict) -> dict:
    """Overlay manifest data onto a job dict for more accurate real-time status."""
    if not manifest:
        # Still normalize the job_dict even without manifest
        job_dict["status"] = _normalize_status(job_dict.get("status", ""))
        job_dict["phase"] = _normalize_phase(job_dict.get("phase", ""))
        return job_dict
    # Manifest is the source of truth for progress during active phases
    m_status = _normalize_status(manifest.get("status", ""))
    m_phase = _normalize_phase(manifest.get("phase", ""))
    db_status = _normalize_status(job_dict.get("status", ""))
    db_phase = _normalize_phase(job_dict.get("phase", ""))

    def _parse_preview_progress(value: str) -> tuple[int, int]:
        if not value or "/" not in value:
            return (0, 0)
        try:
            a, b = value.split("/", 1)
            return (int(a.strip()), int(b.strip()))
        except Exception:
            return (0, 0)

    # If manifest shows more progress than DB, use manifest values
    phase_order = {"discover": 0, "fetch": 1, "filter": 2, "scrape": 3, "combine": 4, "done": 5}
    phase_ahead = phase_order.get(m_phase, -1) > phase_order.get(db_phase, -1)
    progress_ahead = (
        manifest.get("total_fetched", 0) > job_dict.get("total_fetched", 0)
        or manifest.get("total_relevant", 0) > job_dict.get("total_relevant", 0)
        or manifest.get("total_scraped", 0) > job_dict.get("total_scraped", 0)
    )

    preview_done, preview_total = _parse_preview_progress(manifest.get("fetch_progress", "") or manifest.get("preview_progress", ""))
    if preview_total <= 0:
        preview_total = manifest.get("total_discovered", 0) or 0
        preview_done = manifest.get("total_fetched", 0) or manifest.get("total_previewed", 0) or 0
    fetch_in_progress = m_phase == "fetch" and preview_total > 0 and preview_done < preview_total
    fetch_completed = m_phase == "fetch" and preview_total > 0 and preview_done >= preview_total

    # If manifest explicitly says "failed", respect it — don't override back to active
    manifest_explicitly_failed = m_status == "failed"

    should_use_manifest = (
        not manifest_explicitly_failed
        and (
            phase_ahead
            or progress_ahead
            or db_status == "pending"
            or (db_status == "failed" and (fetch_in_progress or m_status in {"fetching", "fetched"}))
        )
    )

    if should_use_manifest:
        effective_phase = m_phase
        effective_status = m_status

        # Detached fetch may update progress while status lags.
        if fetch_in_progress and m_status in {"", "pending", "discovered", "failed"}:
            effective_status = "fetching"
        if fetch_completed and m_status in {"", "pending", "discovered", "fetching"}:
            effective_status = "fetched"
            effective_phase = "filter"

        if effective_status:
            job_dict["status"] = effective_status
        if effective_phase:
            job_dict["phase"] = effective_phase

    job_dict["total_discovered"] = max(job_dict.get("total_discovered", 0), manifest.get("total_discovered", 0))
    job_dict["total_fetched"] = max(job_dict.get("total_fetched", 0), manifest.get("total_fetched", 0) or manifest.get("total_previewed", 0) or 0)
    job_dict["total_relevant"] = max(job_dict.get("total_relevant", 0), manifest.get("total_relevant", 0))
    job_dict["total_scraped"] = max(job_dict.get("total_scraped", 0), manifest.get("total_scraped", 0))
    # Discovery progress
    job_dict["sources_completed"] = manifest.get("sources_completed", 0)
    total_sources = len(manifest.get("sources", []))
    job_dict["total_sources"] = total_sources
    job_dict["discover_progress"] = f"{manifest.get('sources_completed', 0)}/{total_sources}" if total_sources else ""
    if manifest.get("error") and not job_dict.get("error_message"):
        job_dict["error_message"] = manifest["error"]
    # Final normalization — ensure no legacy names leak through
    job_dict["status"] = _normalize_status(job_dict.get("status", ""))
    job_dict["phase"] = _normalize_phase(job_dict.get("phase", ""))
    return job_dict


def _reconcile_manifest_from_files(job_id: str, project_id: int | None, manifest: dict | None) -> tuple[dict, bool]:
    """Recompute progress counters from staging files; useful for detached runs."""
    out = dict(manifest or {})
    changed = False
    sdir = staging_path(job_id, project_id)
    discovered_file = sdir / "discovered.jsonl"
    fetched_file = sdir / "fetched.jsonl"
    index_file = sdir / "filter_index.jsonl"
    scraped_file = sdir / "scraped.jsonl"

    discovered_items = read_jsonl(discovered_file) if discovered_file.exists() else []
    fetched_items = read_jsonl(fetched_file) if fetched_file.exists() else []
    index_items = read_jsonl(index_file) if index_file.exists() else []
    scraped_items = read_jsonl(scraped_file) if scraped_file.exists() else []

    total_discovered = len(discovered_items)
    total_fetched = len(fetched_items)
    total_relevant = sum(1 for it in index_items if it.get("keep"))
    total_scraped = len(scraped_items)

    for key, val in (
        ("total_discovered", total_discovered),
        ("total_fetched", total_fetched),
        ("total_relevant", total_relevant),
        ("total_scraped", total_scraped),
    ):
        if val > int(out.get(key, 0) or 0):
            out[key] = val
            changed = True

    if total_discovered > 0:
        progress = f"{total_fetched}/{total_discovered}"
        if out.get("fetch_progress") != progress:
            out["fetch_progress"] = progress
            changed = True

    # If fetched file is actively changing, treat fetch as running
    recently_updated = False
    if fetched_file.exists():
        try:
            age_secs = datetime.now(timezone.utc).timestamp() - fetched_file.stat().st_mtime
            recently_updated = age_secs < 180
        except Exception:
            recently_updated = False

    if total_discovered > 0 and total_fetched < total_discovered:
        if (out.get("phase") in {"", "discover"}) and total_fetched > 0:
            out["phase"] = "fetch"
            changed = True
        if recently_updated and out.get("phase") == "fetch" and out.get("status") in {"", "pending", "discovered", "failed"}:
            out["status"] = "fetching"
            changed = True
    elif total_discovered > 0 and total_fetched >= total_discovered:
        if out.get("phase") == "fetch" and out.get("status") in {"", "pending", "discovered", "fetching"}:
            out["status"] = "fetched"
            out["phase"] = "filter"
            changed = True

    if changed:
        out["updated_at"] = datetime.now(timezone.utc).isoformat()

    return out, changed


class JobCreate(BaseModel):
    project_id: Optional[int] = None
    source_type: str = "reddit"
    source_subtype: str = "subreddit"  # subreddit, search
    nickname: str = ""
    default_entity: str = ""
    default_geography: str = ""
    config: dict = Field(default_factory=dict)
    # config may contain: subreddit, subreddits, search_query, search_queries,
    # max_pages, sort, relevance_prompt, filter_keywords


class JobOut(BaseModel):
    id: str
    project_id: Optional[int]
    source_type: str
    source_subtype: str
    nickname: str = ""
    default_entity: str = ""
    default_geography: str = ""
    status: str
    phase: str
    total_discovered: int
    total_fetched: int = 0
    total_relevant: int
    total_scraped: int
    sources_completed: int = 0
    total_sources: int = 0
    discover_progress: str = ""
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
            source_subtype=j.source_subtype,
            nickname=j.nickname or "",
            default_entity=j.default_entity or "",
            default_geography=j.default_geography or "",
            status=j.status, phase=j.phase,
            total_discovered=j.total_discovered, total_fetched=0,
            total_relevant=j.total_relevant,
            total_scraped=j.total_scraped, error_message=j.error_message or "",
            config=json_mod.loads(j.source_config) if j.source_config else {},
            created_at=str(j.created_at) if j.created_at else None,
        )
        manifest = read_manifest(j.id, j.project_id)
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
        nickname=data.nickname,
        default_entity=data.default_entity,
        default_geography=data.default_geography,
        source_config=json_mod.dumps(data.config),
        status="pending",
        phase="discover",
    )
    session.add(job)
    session.commit()

    result = JobOut(
        id=job.id, project_id=job.project_id, source_type=job.source_type,
        source_subtype=job.source_subtype,
        nickname=data.nickname,
        default_entity=data.default_entity,
        default_geography=data.default_geography,
        status=job.status, phase=job.phase,
        total_discovered=0, total_relevant=0, total_scraped=0, error_message="",
        config=data.config,
        created_at=str(job.created_at) if job.created_at else None,
    )
    session.close()

    # Start discovery in background
    background_tasks.add_task(_run_discover, job_id, data.source_type, data.config, data.project_id)
    return result


# -------------------------------------------------------
# Analysis runs — MUST be before /{job_id} catch-all
# -------------------------------------------------------

def _compute_data_capabilities(run_id: int, session=None) -> dict:
    """Check what data actually exists for a run and return a capabilities dict.
    Queries ThreadAnalysisResult analysis_types, PostEntity, Keyword, PostAnalysis."""
    from ...db.models import ThreadAnalysisResult, PostEntity, PostAnalysis, Keyword
    from sqlalchemy import func as sa_func

    close = False
    if session is None:
        session = get_session()
        close = True
    try:
        # Which analysis_types have at least one row?
        type_counts = (
            session.query(ThreadAnalysisResult.analysis_type, sa_func.count(ThreadAnalysisResult.id))
            .filter_by(analysis_run_id=run_id)
            .group_by(ThreadAnalysisResult.analysis_type)
            .all()
        )
        type_map = {t: c for t, c in type_counts}

        # Classic table existence checks
        has_post_entities = session.query(sa_func.count(PostEntity.id)).filter_by(analysis_run_id=run_id).scalar() > 0
        has_keywords = session.query(sa_func.count(Keyword.id)).filter_by(analysis_run_id=run_id).scalar() > 0
        has_post_analysis = session.query(sa_func.count(PostAnalysis.id)).filter_by(analysis_run_id=run_id).scalar() > 0

        return {
            "entity_sentiment": type_map.get("entity_sentiment", 0),
            "topic_tagging": type_map.get("topic_tagging", 0),
            "dimension": type_map.get("dimension", 0),
            "pairwise_comparison": type_map.get("pairwise_comparison", 0),
            "sentiment": type_map.get("sentiment", 0),
            "identification": type_map.get("identification", 0),
            "has_post_entities": has_post_entities,
            "has_keywords": has_keywords,
            "has_post_analysis": has_post_analysis,
        }
    finally:
        if close:
            session.close()


def _cache_capabilities(run_id: int, session=None):
    """Compute and persist capabilities to the AnalysisRun row."""
    from ...db.models import AnalysisRun, RawPost
    close = False
    if session is None:
        session = get_session()
        close = True
    try:
        caps = _compute_data_capabilities(run_id, session)
        run = session.query(AnalysisRun).get(run_id)
        if run:
            run.data_capabilities = json_mod.dumps(caps)
            session.commit()
        return caps
    except Exception:
        session.rollback()
        return {}
    finally:
        if close:
            session.close()


@router.post("/analysis-runs/{run_id}/refresh-capabilities")
def refresh_capabilities(run_id: int):
    """Re-compute and cache data capabilities for a run."""
    caps = _cache_capabilities(run_id)
    return {"run_id": run_id, "capabilities": caps}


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
        result = []
        for r in runs:
            # Use cached capabilities; compute if missing
            caps_raw = getattr(r, 'data_capabilities', '{}') or '{}'
            try:
                caps = json_std.loads(caps_raw)
            except Exception:
                caps = {}
            if not caps and r.status == 'done':
                caps = _compute_data_capabilities(r.id, session)
                r.data_capabilities = json_std.dumps(caps)

            result.append({
                "id": r.id,
                "name": r.name,
                "status": r.status,
                "steps": json_std.loads(r.steps) if r.steps else [],
                "started_at": str(r.started_at) if r.started_at else None,
                "completed_at": str(r.completed_at) if r.completed_at else None,
                "error_detail": r.error_detail or "",
                "has_consolidated_tags": bool(getattr(r, 'has_consolidated_tags', 0)),
                "has_consolidated_entities": bool(getattr(r, 'has_consolidated_entities', 0)),
                "capabilities": caps,
            })
        session.commit()  # persist any newly-computed capabilities
        return result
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
            "has_consolidated_tags": bool(getattr(r, 'has_consolidated_tags', 0)),
            "has_consolidated_entities": bool(getattr(r, 'has_consolidated_entities', 0)),
            "capabilities": json_std.loads(getattr(r, 'data_capabilities', '{}') or '{}'),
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
                status=_normalize_status(manifest.get("status", "unknown")), phase=_normalize_phase(manifest.get("phase", "")),
                total_discovered=manifest.get("total_discovered", 0),
                total_fetched=manifest.get("total_fetched", 0) or manifest.get("total_previewed", 0),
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
    proj_id = job.project_id
    session.close()
    manifest = read_manifest(job_id, proj_id)
    d = _manifest_overlay(d, manifest)
    return JobOut(**d)


@router.post("/{job_id}/refresh-progress")
def refresh_job_progress(job_id: str):
    """Force-refresh progress from staging files (useful for detached fetch)."""
    session = get_session()
    job = session.query(ScrapeJob).get(job_id)
    if not job:
        session.close()
        raise HTTPException(status_code=404, detail="Job not found")

    proj_id = job.project_id
    manifest = read_manifest(job_id, proj_id) or {}
    reconciled, changed = _reconcile_manifest_from_files(job_id, proj_id, manifest)
    if changed:
        write_manifest(job_id, reconciled, proj_id)

    # Overlay and persist key counters/status back to DB if they advanced.
    current = {
        "status": job.status,
        "phase": job.phase,
        "total_discovered": job.total_discovered,
        "total_fetched": 0,
        "total_relevant": job.total_relevant,
        "total_scraped": job.total_scraped,
        "error_message": job.error_message or "",
    }
    merged = _manifest_overlay(current, reconciled)

    db_changed = False
    if merged.get("status") and merged["status"] != job.status:
        job.status = merged["status"]
        db_changed = True
    if merged.get("phase") and merged["phase"] != job.phase:
        job.phase = merged["phase"]
        db_changed = True
    if merged.get("total_discovered", 0) > (job.total_discovered or 0):
        job.total_discovered = merged["total_discovered"]
        db_changed = True
    if merged.get("total_relevant", 0) > (job.total_relevant or 0):
        job.total_relevant = merged["total_relevant"]
        db_changed = True
    if merged.get("total_scraped", 0) > (job.total_scraped or 0):
        job.total_scraped = merged["total_scraped"]
        db_changed = True
    if db_changed:
        session.commit()
    session.close()

    return {
        "detail": "progress refreshed",
        "job_id": job_id,
        "status": merged.get("status", ""),
        "phase": merged.get("phase", ""),
        "total_discovered": merged.get("total_discovered", 0),
        "total_fetched": merged.get("total_fetched", 0),
        "total_relevant": merged.get("total_relevant", 0),
        "total_scraped": merged.get("total_scraped", 0),
        "manifest_changed": changed,
        "db_changed": db_changed,
    }


@router.post("/{job_id}/reset")
def reset_job(job_id: str):
    """Reset a job's staging area to start over."""
    proj_id = _job_project_id(job_id)
    reset_staging(job_id, proj_id)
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


# Phase -> (status to set, phase to set, files to keep in staging)
_REWIND_MAP = {
    "discover": ("pending", "discover", set()),
    "fetch":    ("discovered", "fetch", {"discovered.jsonl"}),
    "filter":   ("fetched", "filter", {"discovered.jsonl", "fetched.jsonl"}),
    "scrape":   ("filtered", "scrape", {"discovered.jsonl", "fetched.jsonl", "filter_index.jsonl"}),
    "combine":  ("scraped", "combine", {"discovered.jsonl", "fetched.jsonl", "filter_index.jsonl", "scraped.jsonl"}),
}

@router.post("/{job_id}/rewind/{target_phase}")
def rewind_job(job_id: str, target_phase: str):
    """Rewind a job to a specific earlier phase, keeping data from prior steps."""
    if target_phase not in _REWIND_MAP:
        raise HTTPException(status_code=400, detail=f"Invalid target phase: {target_phase}")

    new_status, new_phase, keep_files = _REWIND_MAP[target_phase]
    proj_id = _job_project_id(job_id)
    sdir = staging_path(job_id, proj_id)

    # Remove files that belong to later phases
    # Preserve: manifest.json, job log files, filter_archive dir, meta companion files
    if sdir.exists():
        for f in sdir.iterdir():
            if f.is_dir():
                continue  # never delete directories (filter_archive, etc.)
            if f.name == "manifest.json" or f.name.startswith("job."):
                continue
            # Keep companion meta files if their data file is kept
            if f.name.endswith(".meta.json"):
                base = f.name.replace(".meta.json", ".jsonl")
                if base in keep_files:
                    continue
            if f.name not in keep_files:
                f.unlink(missing_ok=True)

    # When rewinding to fetch, fetched.jsonl is removed by the file cleanup above
    # (it's not in keep_files for "fetch"), so all items get re-fetched from scratch.
    # discovered.jsonl remains untouched (read-only by fetch phase).

    # Update manifest.json so _manifest_overlay doesn't revert the rewind
    manifest = read_manifest(job_id, proj_id)
    if manifest:
        manifest["status"] = new_status
        manifest["phase"] = new_phase
        manifest.pop("error", None)
        if target_phase == "discover":
            manifest["total_discovered"] = 0
            manifest["total_fetched"] = 0
            manifest["total_relevant"] = 0
            manifest["total_scraped"] = 0
            manifest["sources_completed"] = 0
        elif target_phase in ("fetch", "filter"):
            manifest["total_relevant"] = 0
            manifest["total_scraped"] = 0
            if target_phase == "fetch":
                manifest["total_fetched"] = 0
        elif target_phase in ("scrape", "combine"):
            manifest["total_scraped"] = 0
        write_manifest(job_id, manifest, proj_id)

    session = get_session()
    job = session.query(ScrapeJob).get(job_id)
    if not job:
        session.close()
        raise HTTPException(status_code=404, detail="Job not found")

    job.status = new_status
    job.phase = new_phase
    job.error_message = ""
    # Reset counts for phases after the target
    if target_phase == "discover":
        job.total_discovered = 0
        job.total_relevant = 0
        job.total_scraped = 0
    elif target_phase in ("fetch", "filter"):
        job.total_relevant = 0
        job.total_scraped = 0
        if target_phase == "fetch":
            # Also clear fetched counter
            pass  # already handled by manifest update above
    elif target_phase in ("scrape", "combine"):
        job.total_scraped = 0

    # Also reset total_fetched in manifest when rewinding to fetch
    if target_phase == "fetch" and manifest:
        manifest["total_fetched"] = 0
        manifest.pop("fetch_progress", None)
        write_manifest(job_id, manifest, proj_id)

    session.commit()
    session.close()
    resp = {"detail": f"rewound to {target_phase}"}
    if backup_count:
        resp["backup_info"] = f"Backed up {backup_count} items, stripped fetch data for re-fetch"
    return resp


@router.post("/{job_id}/cancel")
def cancel_job_endpoint(job_id: str):
    """Cancel a running job. The job saves its progress and stops."""
    from ...scraping.base import cancel_job as signal_cancel
    signal_cancel(job_id)
    return {"detail": "cancel signal sent"}


@router.post("/{job_id}/force-fail")
def force_fail_job(job_id: str):
    """Mark a job as failed in both DB and manifest.

    Use when a detached process has been killed externally but the manifest
    still shows it as active, causing _manifest_overlay to override the DB status.
    """
    session = get_session()
    try:
        job = session.query(ScrapeJob).get(job_id)
        if not job:
            raise HTTPException(404, "Job not found")
        old_status = job.status
        job.status = "failed"
        job.error_message = f"Manually stopped (was {old_status})"
        session.commit()
        proj_id = job.project_id
    finally:
        session.close()

    # Also update manifest so _manifest_overlay doesn't revert us
    sdir = staging_path(job_id, proj_id)
    mpath = sdir / "manifest.json"
    if mpath.exists():
        try:
            m = json_mod.loads(mpath.read_text(encoding="utf-8"))
            m["status"] = "failed"
            m["error"] = f"Manually stopped (was {old_status})"
            mpath.write_text(json_mod.dumps(m, indent=2), encoding="utf-8")
        except Exception:
            pass
    return {"detail": "job marked as failed", "phase": job.phase}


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


class JobMetaPatch(BaseModel):
    nickname: Optional[str] = None
    default_entity: Optional[str] = None
    default_geography: Optional[str] = None
    config: Optional[dict] = None

@router.patch("/{job_id}/meta")
def patch_job_meta(job_id: str, data: JobMetaPatch):
    """Update a job's nickname / default targets / config."""
    session = get_session()
    job = session.query(ScrapeJob).get(job_id)
    if not job:
        session.close()
        raise HTTPException(status_code=404, detail="Job not found")
    if data.nickname is not None:
        job.nickname = data.nickname
    if data.default_entity is not None:
        job.default_entity = data.default_entity
    if data.default_geography is not None:
        job.default_geography = data.default_geography
    if data.config is not None:
        job.source_config = json_mod.dumps(data.config)
    session.commit()
    session.close()
    return {"detail": "meta updated"}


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
    proj_id = parent.project_id
    parent_manifest = read_manifest(job_id, proj_id)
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
        project_id=proj_id,
        source_type=parent.source_type,
        source_subtype=parent.source_subtype,
        source_config=json_mod.dumps(new_config),
        status="fetched" if parent_manifest.get("phase") not in ("discover",) else "discovered",
        phase="filter" if parent_manifest.get("phase") not in ("discover",) else "fetch",
        total_discovered=parent_manifest.get("total_discovered", 0),
    )
    session.add(new_job)
    session.commit()

    # Copy staging files (discovered.jsonl, fetched.jsonl, manifest) — but NOT filter_index.jsonl
    parent_staging = staging_path(job_id, proj_id)
    new_staging = staging_path(new_id, proj_id)
    new_staging.mkdir(parents=True, exist_ok=True)

    for fname in ("discovered.jsonl", "fetched.jsonl"):
        src = parent_staging / fname
        if src.exists():
            shutil.copy2(src, new_staging / fname)

    # Write new manifest pointing at filter phase
    new_manifest = {
        "job_id": new_id,
        "project_id": proj_id,
        "phase": new_job.phase,
        "source_type": parent.source_type,
        "sources": parent_manifest.get("sources", []),
        "config": new_config,
        "status": new_job.status,
        "total_discovered": parent_manifest.get("total_discovered", 0),
        "total_fetched": parent_manifest.get("total_fetched", 0) or parent_manifest.get("total_previewed", 0),
        "forked_from": job_id,
    }
    write_manifest(new_id, new_manifest, proj_id)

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
# Resume discovery (continue from where it left off)
# -------------------------------------------------------
@router.post("/{job_id}/resume-discover")
def resume_discover(job_id: str, background_tasks: BackgroundTasks):
    """Resume discovery for a job that was interrupted or failed during discover."""
    session = get_session()
    job = session.query(ScrapeJob).get(job_id)
    if not job:
        session.close()
        raise HTTPException(status_code=404, detail="Job not found")
    proj_id = job.project_id
    config = json_mod.loads(job.source_config) if job.source_config else {}
    source_type = job.source_type
    job.status = "discovering"
    job.phase = "discover"
    job.error_message = ""
    session.commit()
    session.close()
    background_tasks.add_task(_run_discover, job_id, source_type, config, proj_id)
    return {"detail": "discovery resumed"}


class RediscoverRequest(BaseModel):
    """Re-run discovery from scratch on the same sources with updated settings."""
    max_posts_per_search: int | None = None
    max_pages: int | None = None
    sort: str | None = None
    time_filter: str | None = None
    search_sort: str | None = None
    search_time_filter: str | None = None
    min_score: int | None = None
    min_comments: int | None = None
    date_from: str | None = None
    date_to: str | None = None


@router.post("/{job_id}/rediscover")
def rediscover(job_id: str, body: RediscoverRequest, background_tasks: BackgroundTasks):
    """Re-run discovery from scratch on the same sources.
    Resets the manifest so all sources are re-scanned. Existing discovered items
    are preserved (deduped by URL), so this will find anything new that Reddit
    returns on a fresh pass with the updated settings."""
    session = get_session()
    job = session.query(ScrapeJob).get(job_id)
    if not job:
        session.close()
        raise HTTPException(status_code=404, detail="Job not found")

    not_allowed = {"discovering", "fetching", "filtering", "scraping", "combining", "running"}
    if job.status in not_allowed:
        session.close()
        raise HTTPException(status_code=409,
                            detail=f"Cannot rediscover while job is {job.status}")

    proj_id = job.project_id
    config = json_mod.loads(job.source_config) if job.source_config else {}
    source_type = job.source_type

    # Apply overrides
    for key in ("max_posts_per_search", "max_pages", "sort", "time_filter",
                "search_sort", "search_time_filter", "min_score", "min_comments",
                "date_from", "date_to"):
        val = getattr(body, key, None)
        if val is not None:
            config[key] = val

    # Save the phase to return to afterwards
    return_status = job.status
    return_phase = job.phase

    job.source_config = json_mod.dumps(config)
    job.status = "discovering"
    job.phase = "discover"
    job.error_message = ""
    session.commit()
    session.close()

    # Reset manifest — clear sources_completed and search_tracking so
    # discover() iterates all sources from scratch. Existing discovered.jsonl
    # is kept so URLs are deduped.
    manifest = read_manifest(job_id, proj_id) or {}
    manifest["sources_completed"] = 0
    manifest["search_tracking"] = {}
    manifest["status"] = "discovering"
    manifest["phase"] = "discover"
    # Update config in manifest
    manifest["config"] = {k: config.get(k) for k in (
        "max_pages", "sort", "time_filter", "search_sort", "search_time_filter",
        "min_score", "min_comments", "cartesian_mode", "max_posts_per_search",
        "date_from", "date_to") if config.get(k) is not None}
    # Store return state
    manifest["_incremental_return_status"] = return_status
    manifest["_incremental_return_phase"] = return_phase
    write_manifest(job_id, manifest, proj_id)

    background_tasks.add_task(
        _run_incremental_discover, job_id, source_type, config, proj_id,
        return_status, return_phase)
    return {"detail": f"Rediscovery started — re-scanning all {len(config.get('subreddits', []))} subs + {len(config.get('search_queries', []))} queries with updated settings"}


# -------------------------------------------------------
# Incremental pipeline — re-run phases on a completed/later-phase job
# -------------------------------------------------------

class FilterRequest(BaseModel):
    fresh: bool = False  # True = archive current index & re-run from scratch

class IncrementalDiscoverRequest(BaseModel):
    """Add new sources and discover incrementally.
    New subreddits/queries are appended to the job config.
    Only the new sources are discovered (existing ones are skipped).
    Later-phase JSONL files are preserved — fetch/filter/scrape can
    then process only the newly discovered items."""
    subreddits: list[str] = Field(default_factory=list)
    search_queries: list[str] = Field(default_factory=list)
    # Cartesian cross-join flags (only relevant when cartesian_mode is on).
    # By default OFF — only new_subs × new_queries are generated.
    # When enabled, also cross new items with the existing historical items.
    cross_existing_queries: bool = False   # new_subs × old_queries
    cross_existing_subs: bool = False      # old_subs × new_queries
    # Optionally override discovery settings for the new sources
    max_pages: int | None = None
    sort: str | None = None
    time_filter: str | None = None
    search_sort: str | None = None
    search_time_filter: str | None = None
    max_posts_per_search: int | None = None
    min_score: int | None = None
    min_comments: int | None = None
    date_from: str | None = None
    date_to: str | None = None


@router.post("/{job_id}/incremental-discover")
def incremental_discover(job_id: str, body: IncrementalDiscoverRequest,
                         background_tasks: BackgroundTasks):
    """Add new subreddits/queries and discover only the new sources.
    Works from any post-discover status (discovered, fetched, filtered,
    scraped, done). Preserves all existing staging files."""
    session = get_session()
    job = session.query(ScrapeJob).get(job_id)
    if not job:
        session.close()
        raise HTTPException(status_code=404, detail="Job not found")

    not_allowed = {"pending", "discovering", "fetching", "filtering",
                   "scraping", "combining", "running"}
    if job.status in not_allowed:
        session.close()
        raise HTTPException(status_code=409,
                            detail=f"Cannot start incremental discover while job is {job.status}")

    proj_id = job.project_id
    config = json_mod.loads(job.source_config) if job.source_config else {}
    source_type = job.source_type

    # Merge new sources into existing config
    existing_subs = set(config.get("subreddits", []))
    existing_queries = set(config.get("search_queries", []))
    new_subs = [s.strip() for s in body.subreddits if s.strip() and s.strip() not in existing_subs]
    new_queries = [q.strip() for q in body.search_queries if q.strip() and q.strip() not in existing_queries]

    if not new_subs and not new_queries:
        session.close()
        raise HTTPException(status_code=400,
                            detail="No new subreddits or queries to add (all already exist in config)")

    # Update config with merged sources
    config["subreddits"] = config.get("subreddits", []) + new_subs
    config["search_queries"] = config.get("search_queries", []) + new_queries

    # Apply optional overrides for discovery settings
    for key in ("max_pages", "sort", "time_filter", "search_sort",
                "search_time_filter", "max_posts_per_search",
                "min_score", "min_comments", "date_from", "date_to"):
        val = getattr(body, key, None)
        if val is not None:
            config[key] = val

    # Save the phase we need to return to after discovery
    return_status = job.status
    return_phase = job.phase

    job.source_config = json_mod.dumps(config)
    job.status = "discovering"
    job.phase = "discover"
    job.error_message = ""
    session.commit()
    session.close()

    # Update manifest: extend sources list so discover() iterates only new ones
    manifest = read_manifest(job_id, proj_id) or {}
    old_sources = manifest.get("sources", [])
    old_sources_completed = manifest.get("sources_completed", len(old_sources))

    # Build new source entries matching discover()'s format
    cartesian = config.get("cartesian_mode", False)
    old_subs = config.get("subreddits", [])
    old_queries = config.get("search_queries", [])
    new_source_entries = []
    if cartesian and (new_subs or new_queries):
        # Cartesian mode — always cross new×new; optionally cross with existing
        seen = set()
        # 1) new_subs × new_queries (always)
        for sub in new_subs:
            for q in new_queries:
                key = (sub, q)
                if key not in seen:
                    seen.add(key)
                    new_source_entries.append({"type": "subreddit_search", "subreddit": sub,
                                               "query": q, "value": f"r/{sub}: {q}"})
        # 2) new_subs × old_queries (opt-in)
        if body.cross_existing_queries:
            for sub in new_subs:
                for q in old_queries:
                    key = (sub, q)
                    if key not in seen:
                        seen.add(key)
                        new_source_entries.append({"type": "subreddit_search", "subreddit": sub,
                                                   "query": q, "value": f"r/{sub}: {q}"})
        # 3) old_subs × new_queries (opt-in)
        if body.cross_existing_subs:
            for sub in old_subs:
                for q in new_queries:
                    key = (sub, q)
                    if key not in seen:
                        seen.add(key)
                        new_source_entries.append({"type": "subreddit_search", "subreddit": sub,
                                                   "query": q, "value": f"r/{sub}: {q}"})
    else:
        for s in new_subs:
            new_source_entries.append({"type": "subreddit", "value": s})
        for q in new_queries:
            new_source_entries.append({"type": "search", "value": q})

    # Append new sources after existing ones
    manifest["sources"] = old_sources + new_source_entries
    # Set sources_completed to skip all old sources — discover() iterates from here
    manifest["sources_completed"] = old_sources_completed
    manifest["status"] = "discovering"
    manifest["phase"] = "discover"
    # Store return state so we know where to go back after incremental discover
    manifest["_incremental_return_status"] = return_status
    manifest["_incremental_return_phase"] = return_phase
    write_manifest(job_id, manifest, proj_id)

    background_tasks.add_task(
        _run_incremental_discover, job_id, source_type, config, proj_id,
        return_status, return_phase
    )
    return {
        "detail": f"Incremental discovery started: +{len(new_subs)} subreddits, +{len(new_queries)} queries",
        "added_subreddits": new_subs,
        "added_queries": new_queries,
    }


@router.post("/{job_id}/incremental-fetch")
def incremental_fetch(job_id: str, background_tasks: BackgroundTasks):
    """Fetch any discovered items not yet in fetched.jsonl.
    Works from any post-discover status. Preserves existing filter/scrape data."""
    session = get_session()
    job = session.query(ScrapeJob).get(job_id)
    if not job:
        session.close()
        raise HTTPException(status_code=404, detail="Job not found")

    not_allowed = {"pending", "discovering", "fetching", "filtering",
                   "scraping", "combining", "running"}
    if job.status in not_allowed:
        session.close()
        raise HTTPException(status_code=409,
                            detail=f"Cannot start incremental fetch while job is {job.status}")

    proj_id = job.project_id
    return_status = job.status
    return_phase = job.phase
    job.status = "fetching"
    job.phase = "fetch"
    job.error_message = ""
    session.commit()
    session.close()

    manifest = read_manifest(job_id, proj_id) or {}
    manifest.pop("error", None)
    manifest["status"] = "fetching"
    manifest["phase"] = "fetch"
    manifest["_incremental_return_status"] = return_status
    manifest["_incremental_return_phase"] = return_phase
    write_manifest(job_id, manifest, proj_id)

    background_tasks.add_task(_run_incremental_fetch, job_id, proj_id,
                              return_status, return_phase)
    return {"detail": "incremental fetch started"}


@router.post("/{job_id}/incremental-filter")
def incremental_filter(job_id: str, body: FilterRequest = FilterRequest(),
                       background_tasks: BackgroundTasks = None):
    """Filter any fetched items not yet in filter_index.jsonl.
    Works from any post-fetch status. Preserves existing scrape data."""
    session = get_session()
    job = session.query(ScrapeJob).get(job_id)
    if not job:
        session.close()
        raise HTTPException(status_code=404, detail="Job not found")

    not_allowed = {"pending", "discovering", "fetching", "filtering",
                   "scraping", "combining", "running"}
    if job.status in not_allowed:
        session.close()
        raise HTTPException(status_code=409,
                            detail=f"Cannot start incremental filter while job is {job.status}")

    proj_id = job.project_id
    return_status = job.status
    return_phase = job.phase
    job.status = "filtering"
    job.phase = "filter"
    job.error_message = ""
    session.commit()
    session.close()

    manifest = read_manifest(job_id, proj_id) or {}
    manifest.pop("error", None)
    manifest["status"] = "filtering"
    manifest["phase"] = "filter"
    manifest["_incremental_return_status"] = return_status
    manifest["_incremental_return_phase"] = return_phase
    write_manifest(job_id, manifest, proj_id)

    background_tasks.add_task(_run_incremental_filter, job_id, proj_id,
                              body.fresh, return_status, return_phase)
    return {"detail": f"incremental filter started (fresh={body.fresh})"}


@router.post("/{job_id}/incremental-scrape")
def incremental_scrape(job_id: str, background_tasks: BackgroundTasks):
    """Scrape any filtered items not yet fully scraped.
    Works from any post-filter status."""
    session = get_session()
    job = session.query(ScrapeJob).get(job_id)
    if not job:
        session.close()
        raise HTTPException(status_code=404, detail="Job not found")

    not_allowed = {"pending", "discovering", "fetching", "filtering",
                   "scraping", "combining", "running"}
    if job.status in not_allowed:
        session.close()
        raise HTTPException(status_code=409,
                            detail=f"Cannot start incremental scrape while job is {job.status}")

    proj_id = job.project_id
    return_status = job.status
    return_phase = job.phase
    job.status = "scraping"
    job.phase = "scrape"
    job.error_message = ""
    session.commit()
    session.close()

    manifest = read_manifest(job_id, proj_id) or {}
    manifest.pop("error", None)
    manifest["status"] = "scraping"
    manifest["phase"] = "scrape"
    manifest["_incremental_return_status"] = return_status
    manifest["_incremental_return_phase"] = return_phase
    write_manifest(job_id, manifest, proj_id)

    background_tasks.add_task(_run_incremental_scrape, job_id, proj_id,
                              return_status, return_phase)
    return {"detail": "incremental scrape started"}


@router.post("/{job_id}/incremental-all")
def incremental_all(job_id: str, background_tasks: BackgroundTasks):
    """Run incremental fetch → filter → scrape → combine in sequence.
    Processes only items not yet handled by each phase."""
    session = get_session()
    job = session.query(ScrapeJob).get(job_id)
    if not job:
        session.close()
        raise HTTPException(status_code=404, detail="Job not found")

    not_allowed = {"pending", "discovering", "fetching", "filtering",
                   "scraping", "combining", "running"}
    if job.status in not_allowed:
        session.close()
        raise HTTPException(status_code=409,
                            detail=f"Cannot start incremental pipeline while job is {job.status}")

    proj_id = job.project_id
    job.status = "fetching"
    job.phase = "fetch"
    job.error_message = ""
    session.commit()
    session.close()

    manifest = read_manifest(job_id, proj_id) or {}
    manifest.pop("error", None)
    manifest["status"] = "fetching"
    manifest["phase"] = "fetch"
    write_manifest(job_id, manifest, proj_id)

    background_tasks.add_task(_run_incremental_all, job_id, proj_id)
    return {"detail": "incremental pipeline started (fetch → filter → scrape → combine)"}


# -------------------------------------------------------
# Preview phase (fetch first page of each thread)
# -------------------------------------------------------
@router.post("/{job_id}/preview")
def trigger_preview(job_id: str, background_tasks: BackgroundTasks):
    """Trigger the fetch phase: fetch first page of each discovered thread."""
    session = get_session()
    job = session.query(ScrapeJob).get(job_id)
    if not job:
        session.close()
        raise HTTPException(status_code=404, detail="Job not found")
    job.status = "fetching"
    job.phase = "fetch"
    job.error_message = ""
    session.commit()
    proj_id = job.project_id
    session.close()
    # Also clear error in manifest so _manifest_overlay doesn't re-surface it
    manifest = read_manifest(job_id, proj_id) or {}
    manifest.pop("error", None)
    manifest["status"] = "fetching"
    manifest["phase"] = "fetch"
    write_manifest(job_id, manifest, proj_id)
    background_tasks.add_task(_run_preview, job_id, proj_id)
    return {"detail": "fetch started"}


# -------------------------------------------------------
# Detached phase runner — launches run_phase.py in a new console window
# -------------------------------------------------------
class DetachedPhaseRequest(BaseModel):
    phase: str = "fetch"
    workers: int = 4
    rate: float = 4.0
    # Fetch-specific
    fetch_full: bool = False
    fetch_top_n: int = 0
    max_comments: int = 10
    # Filter-specific
    fresh: bool = False

# Keep legacy alias
class DetachedFetchRequest(DetachedPhaseRequest):
    pass

@router.post("/{job_id}/run-detached")
def trigger_detached_phase(job_id: str, opts: DetachedPhaseRequest = DetachedPhaseRequest()):
    """Launch any pipeline phase in a separate console window that survives tool restarts."""
    import subprocess, sys

    valid_phases = {"discover", "fetch", "filter", "scrape", "combine"}
    if opts.phase not in valid_phases:
        raise HTTPException(status_code=400, detail=f"Invalid phase: {opts.phase}")

    session = get_session()
    job = session.query(ScrapeJob).get(job_id)
    if not job:
        session.close()
        raise HTTPException(status_code=404, detail="Job not found")
    session.close()

    project_root = Path(__file__).resolve().parents[3]
    python = sys.executable
    script = str(project_root / "run_phase.py")
    cmd = [python, script, job_id, opts.phase,
           "--workers", str(opts.workers),
           "--rate", str(opts.rate)]

    if opts.phase == "fetch":
        cmd.extend(["--max-comments", str(opts.max_comments)])
        if opts.fetch_full:
            cmd.append("--full")
        if opts.fetch_top_n > 0:
            cmd.extend(["--top-n", str(opts.fetch_top_n)])
    if opts.phase == "filter" and opts.fresh:
        cmd.append("--fresh")

    creation_flags = 0
    if sys.platform == "win32":
        creation_flags = subprocess.CREATE_NEW_CONSOLE
    subprocess.Popen(cmd, cwd=str(project_root), creationflags=creation_flags)

    return {"detail": f"Detached {opts.phase} launched in new console (job {job_id})"}


@router.post("/{job_id}/preview-detached")
def trigger_preview_detached(job_id: str, opts: DetachedFetchRequest = DetachedFetchRequest()):
    """Legacy endpoint — redirects to generic detached runner for fetch phase."""
    opts.phase = "fetch"
    return trigger_detached_phase(job_id, opts)


# -------------------------------------------------------
# Ingest previewed data into RawPost table for analysis
# -------------------------------------------------------
@router.post("/{job_id}/ingest-preview")
def ingest_preview(job_id: str):
    """Ingest fetched items from fetched.jsonl into the RawPost
    table so analysis can run on them before the combine phase.
    Posts are created with scrape_status='partial'. Already-ingested URLs
    are skipped (idempotent)."""
    from ...db.models import RawPost
    from datetime import datetime as dt, timezone as tz

    proj_id = _job_project_id(job_id)
    fetched_file = staging_path(job_id, proj_id) / "fetched.jsonl"
    fetched = read_jsonl(fetched_file) if fetched_file.exists() else []
    if not fetched:
        raise HTTPException(status_code=400, detail="No fetched items to ingest")

    session = get_session()
    # Get existing URLs from this job to skip
    existing_urls = {
        r[0] for r in session.query(RawPost.source_url)
        .filter(RawPost.scrape_job_id == job_id).all()
    }

    ingested = 0
    for it in fetched:
        url = it.get("url", "")
        if not url or url in existing_urls:
            continue
        # Parse created date
        created = None
        if it.get("source_created_utc"):
            try:
                created = dt.fromtimestamp(it["source_created_utc"], tz=tz.utc)
            except (ValueError, TypeError, OSError):
                pass
        elif it.get("source_created_date"):
            try:
                created = dt.fromisoformat(str(it["source_created_date"]))
            except (ValueError, TypeError):
                pass

        snippet = it.get("snippet", "") or (it.get("title", "") + " " + it.get("body", ""))[:500]
        post = RawPost(
            scrape_job_id=job_id,
            source_type="reddit",
            source_url=url,
            scrape_status="partial",
            title=it.get("title", ""),
            snippet=snippet,
            author=it.get("author", ""),
            source_created_date=created,
            score=it.get("score", 0),
            num_comments=it.get("num_comments", 0),
            subreddit=it.get("subreddit", ""),
        )
        session.add(post)
        existing_urls.add(url)
        ingested += 1

        if ingested % 50 == 0:
            session.commit()

    session.commit()
    session.close()
    return {"detail": f"Ingested {ingested} previewed posts into DB (of {len(fetched)} fetched)", "ingested": ingested}


# -------------------------------------------------------
# Filter phase
# -------------------------------------------------------

@router.post("/{job_id}/filter")
def trigger_filter(job_id: str, body: FilterRequest = FilterRequest(),
                   background_tasks: BackgroundTasks = None):
    """Trigger the relevance filter phase.
    fresh=True archives the current filter_index and re-runs on all items.
    fresh=False (default) continues where the last run left off."""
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
    background_tasks.add_task(_run_filter, job_id, project_id, fresh=body.fresh)
    return {"detail": f"filter started (fresh={body.fresh})"}


# -------------------------------------------------------
# Filter runs — list archived + active index metadata
# -------------------------------------------------------
@router.get("/{job_id}/filter-runs")
def list_filter_runs(job_id: str):
    """List all filter runs (archived + active) with their metadata."""
    proj_id = _job_project_id(job_id)
    sdir = staging_path(job_id, proj_id)

    runs = []

    # Active index
    meta_file = sdir / "filter_index.meta.json"
    index_file = sdir / "filter_index.jsonl"
    if meta_file.exists():
        try:
            meta = json_mod.loads(meta_file.read_text(encoding="utf-8"))
        except Exception:
            meta = {}
        meta["run_id"] = "active"
        meta["is_active"] = True
        if index_file.exists() and "total_items" not in meta:
            items = read_jsonl(index_file)
            meta["total_items"] = len(items)
            meta["total_kept"] = sum(1 for r in items if r.get("keep"))
        runs.append(meta)
    elif index_file.exists():
        # Index exists without metadata (legacy)
        items = read_jsonl(index_file)
        runs.append({
            "run_id": "active",
            "is_active": True,
            "mode": "unknown",
            "total_items": len(items),
            "total_kept": sum(1 for r in items if r.get("keep")),
        })

    # Archived runs
    archive_dir = sdir / "filter_archive"
    if archive_dir.exists():
        for f in sorted(archive_dir.iterdir(), reverse=True):
            if f.suffix == ".jsonl":
                run_id = f.stem
                meta_path = archive_dir / f"{run_id}.meta.json"
                if meta_path.exists():
                    try:
                        meta = json_mod.loads(meta_path.read_text(encoding="utf-8"))
                    except Exception:
                        meta = {}
                else:
                    meta = {}
                meta["run_id"] = run_id
                meta["is_active"] = False
                if "total_items" not in meta:
                    items = read_jsonl(f)
                    meta["total_items"] = len(items)
                    meta["total_kept"] = sum(1 for r in items if r.get("keep"))
                runs.append(meta)

    return {"runs": runs}


@router.post("/{job_id}/filter-select/{run_id}")
def select_filter_run(job_id: str, run_id: str):
    """Restore an archived filter run as the active index.
    Archives the current active index first (if any)."""
    import shutil
    proj_id = _job_project_id(job_id)
    sdir = staging_path(job_id, proj_id)
    archive_dir = sdir / "filter_archive"

    src_index = archive_dir / f"{run_id}.jsonl"
    src_meta = archive_dir / f"{run_id}.meta.json"
    if not src_index.exists():
        raise HTTPException(status_code=404, detail=f"Archived run '{run_id}' not found")

    # Archive current active index first
    active_index = sdir / "filter_index.jsonl"
    if active_index.exists():
        from ...scraping.reddit import RedditScraper
        RedditScraper._archive_filter_index(sdir)

    # Copy archived run to active
    shutil.copy2(src_index, sdir / "filter_index.jsonl")
    if src_meta.exists():
        shutil.copy2(src_meta, sdir / "filter_index.meta.json")

    # Update manifest + DB counters
    items = read_jsonl(sdir / "filter_index.jsonl")
    total_kept = sum(1 for r in items if r.get("keep"))

    manifest = read_manifest(job_id, proj_id) or {}
    manifest["total_relevant"] = total_kept
    manifest["status"] = "filtered"
    manifest["phase"] = "scrape"
    write_manifest(job_id, manifest, proj_id)

    _update_job_db(job_id, total_relevant=total_kept, status="filtered", phase="scrape")

    return {"detail": f"Restored filter run '{run_id}' as active ({total_kept} kept items)",
            "total_relevant": total_kept}


# -------------------------------------------------------
# Skip filter — mark all fetched items as relevant
# -------------------------------------------------------
@router.post("/{job_id}/skip-filter")
def skip_filter(job_id: str):
    """Skip the filter phase entirely. Creates a filter_index with all
    fetched items marked as keep=True and advances to the scrape phase."""
    from datetime import datetime, timezone

    proj_id = _job_project_id(job_id)
    sdir = staging_path(job_id, proj_id)
    fetched_file = sdir / "fetched.jsonl"
    index_file = sdir / "filter_index.jsonl"
    meta_file = sdir / "filter_index.meta.json"

    fetched = read_jsonl(fetched_file) if fetched_file.exists() else []
    if not fetched:
        raise HTTPException(status_code=400, detail="No fetched items — run fetch first")

    # Archive existing filter index if present
    if index_file.exists():
        from ...scraping.reddit import RedditScraper
        RedditScraper._archive_filter_index(sdir)

    # Create all-keep index
    now = datetime.now(timezone.utc).isoformat()
    entries = []
    for item in fetched:
        entries.append({
            "url": item["url"],
            "title": item.get("title", ""),
            "snippet": item.get("snippet", ""),
            "keep": True,
            "confidence": 1.0,
            "method": "skip",
            "reason": "Filter skipped — all items included",
            "keyword_matches": [],
        })
    write_jsonl(index_file, entries)

    # Write metadata
    meta = {
        "mode": "skip",
        "threshold": 0,
        "keywords": [],
        "prompt": "",
        "topics": [],
        "started_at": now,
        "completed_at": now,
        "total_items": len(entries),
        "total_kept": len(entries),
    }
    meta_file.write_text(json_mod.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")

    # Update manifest + DB
    manifest = read_manifest(job_id, proj_id) or {}
    manifest["total_relevant"] = len(entries)
    manifest["status"] = "filtered"
    manifest["phase"] = "scrape"
    write_manifest(job_id, manifest, proj_id)

    _update_job_db(job_id, total_relevant=len(entries), status="filtered", phase="scrape")

    return {"detail": f"Filter skipped — all {len(entries)} fetched items marked relevant",
            "total_relevant": len(entries)}


# -------------------------------------------------------
# Pipeline tally — detailed snapshot from staging files
# -------------------------------------------------------
@router.get("/{job_id}/pipeline-tally")
def pipeline_tally(job_id: str):
    """Compute a detailed tally/snapshot of the pipeline state from staging files.
    Uses fast regex extraction for large JSONL files (discovered/fetched) to avoid
    expensive full-JSON parsing of multi-hundred-MB files.
    Handles both new-format (fetched.jsonl) and legacy (inline in discovered.jsonl)."""
    import re as _re
    proj_id = _job_project_id(job_id)
    sdir = staging_path(job_id, proj_id)

    discovered_file = sdir / "discovered.jsonl"
    fetched_file = sdir / "fetched.jsonl"
    index_file = sdir / "filter_index.jsonl"
    scraped_file = sdir / "scraped.jsonl"

    # Small files: regular read_jsonl is fine
    index = read_jsonl(index_file) if index_file.exists() else []
    scraped = read_jsonl(scraped_file) if scraped_file.exists() else []
    scraped_urls = {it["url"] for it in scraped}

    _url_re = _re.compile(rb'"url"\s*:\s*"(https?://[^"]*)"')
    _ff_re = _re.compile(rb'"full_fetched"\s*:\s*true')

    if fetched_file.exists():
        # ---- Fast regex path: stream large files extracting only needed fields ----

        # Discovered: count all non-empty lines, extract URLs
        total_discovered = 0
        discovered_urls: set[bytes] = set()
        if discovered_file.exists():
            with open(discovered_file, "rb") as f:
                for line in f:
                    if not line.strip():
                        continue
                    total_discovered += 1
                    m = _url_re.search(line)
                    if m:
                        discovered_urls.add(m.group(1))

        # Fetched: extract URL + full_fetched flag
        fetched_urls: set[bytes] = set()
        fetched_complete = 0
        fetched_incomplete = 0
        fetched_full: dict[bytes, bool] = {}
        with open(fetched_file, "rb") as f:
            for line in f:
                m = _url_re.search(line)
                if not m:
                    continue
                url = m.group(1)
                fetched_urls.add(url)
                is_full = bool(_ff_re.search(line))
                fetched_full[url] = is_full
                if is_full:
                    fetched_complete += 1
                else:
                    fetched_incomplete += 1

        total_fetched = len(fetched_urls)
        not_yet_fetched = len(discovered_urls - fetched_urls)
    else:
        # ---- Legacy path: fetched data is inline in discovered.jsonl ----
        discovered = read_jsonl(discovered_file) if discovered_file.exists() else []
        total_discovered = len(discovered)
        fetched = [it for it in discovered if it.get("preview_fetched") or it.get("body") or it.get("comments")]
        fetched_urls_str = {it["url"] for it in fetched}
        fetched_complete = sum(1 for it in fetched if it.get("full_fetched"))
        fetched_incomplete = len(fetched) - fetched_complete
        not_yet_fetched = sum(1 for d in discovered if d["url"] not in fetched_urls_str)
        total_fetched = len(fetched)
        fetched_full = {it["url"].encode(): bool(it.get("full_fetched")) for it in fetched}

    # Filter breakdown
    filtered_in = sum(1 for r in index if r.get("keep"))
    filtered_out = sum(1 for r in index if not r.get("keep"))

    # Of filtered-in, how many are complete vs incomplete
    kept_complete = 0
    kept_incomplete = 0
    kept_scraped = 0
    for r in index:
        if not r.get("keep"):
            continue
        url_b = r["url"].encode()
        if fetched_full.get(url_b):
            kept_complete += 1
        else:
            kept_incomplete += 1
        if r["url"] in scraped_urls:
            kept_scraped += 1

    return {
        "total_discovered": total_discovered,
        "not_yet_fetched": not_yet_fetched,
        "total_fetched": total_fetched,
        "fetched_complete": fetched_complete,
        "fetched_incomplete": fetched_incomplete,
        "total_filtered": len(index),
        "filtered_in": filtered_in,
        "filtered_out": filtered_out,
        "kept_complete": kept_complete,
        "kept_incomplete": kept_incomplete,
        "kept_scraped": kept_scraped,
        "total_scraped": len(scraped),
    }


# -------------------------------------------------------
# Review: return fetched + filter results for user review
# -------------------------------------------------------
@router.get("/{job_id}/review", response_model=list[ReviewItem])
def get_review_items(job_id: str):
    """Get the filtered items for user review/approval."""
    proj_id = _job_project_id(job_id)
    sdir = staging_path(job_id, proj_id)
    fetched = read_jsonl(sdir / "fetched.jsonl") if (sdir / "fetched.jsonl").exists() else []
    index = read_jsonl(sdir / "filter_index.jsonl") if (sdir / "filter_index.jsonl").exists() else []

    index_map = {r["url"]: r for r in index}

    items = []
    for d in fetched:
        f = index_map.get(d["url"], {})
        comments_list = d.get("comments", [])
        top_comments = [c.get("body", "") for c in comments_list[:20] if c.get("body")] if comments_list else []
        items.append(ReviewItem(
            url=d["url"],
            title=d.get("title", ""),
            snippet=d.get("snippet", ""),
            body=d.get("body", ""),
            top_comments=top_comments,
            relevant=f.get("keep", False),
            relevance_score=f.get("confidence", 0.0),
            reason=f.get("reason", ""),
            user_override=f.get("user_override"),
        ))
    return items


@router.post("/{job_id}/approve")
def approve_items(job_id: str, data: ApproveRequest):
    """Apply user overrides to filter_index.jsonl and update kept count."""
    proj_id = _job_project_id(job_id)
    index_file = staging_path(job_id, proj_id) / "filter_index.jsonl"
    items = read_jsonl(index_file) if index_file.exists() else []

    if not items:
        raise HTTPException(status_code=400, detail="No filtered items found. Run filter first.")

    # Apply overrides
    kept_count = 0
    for item in items:
        url = item["url"]
        if url in data.overrides:
            item["user_override"] = data.overrides[url]
        if item.get("user_override") is True or (item.get("user_override") is None and item.get("keep")):
            kept_count += 1

    write_jsonl(index_file, items)

    # Update job status
    session = get_session()
    job = session.query(ScrapeJob).get(job_id)
    if job:
        job.total_relevant = kept_count
        session.commit()
    session.close()

    return {"detail": "overrides saved", "total_relevant": kept_count}


# -------------------------------------------------------
# Scrape phase (incremental comments)
# -------------------------------------------------------
@router.post("/{job_id}/scrape")
def trigger_scrape(job_id: str, background_tasks: BackgroundTasks):
    """Trigger the incremental scrape phase (fetch missing comments)."""
    session = get_session()
    job = session.query(ScrapeJob).get(job_id)
    if not job:
        session.close()
        raise HTTPException(status_code=404, detail="Job not found")
    job.status = "scraping"
    job.phase = "scrape"
    job.error_message = ""
    session.commit()
    proj_id = job.project_id
    session.close()
    # Clear error in manifest so it doesn't resurface
    manifest = read_manifest(job_id, proj_id) or {}
    manifest.pop("error", None)
    manifest["status"] = "scraping"
    write_manifest(job_id, manifest, proj_id)
    background_tasks.add_task(_run_scrape, job_id, proj_id)
    return {"detail": "scrape started"}


# -------------------------------------------------------
# Combine phase (merge to raw files + DB)
# -------------------------------------------------------
@router.post("/{job_id}/combine")
def trigger_combine(job_id: str, background_tasks: BackgroundTasks):
    """Trigger the combine phase: merge data into raw files + DB."""
    session = get_session()
    job = session.query(ScrapeJob).get(job_id)
    if not job:
        session.close()
        raise HTTPException(status_code=404, detail="Job not found")
    job.status = "combining"
    job.phase = "combine"
    session.commit()
    proj_id = job.project_id
    session.close()
    background_tasks.add_task(_run_combine, job_id, proj_id)
    return {"detail": "combine started"}


# -------------------------------------------------------
# Run-All: discover → fetch → filter → scrape → combine
# -------------------------------------------------------
@router.post("/{job_id}/run-all")
def trigger_run_all(job_id: str, background_tasks: BackgroundTasks):
    """Run discover → fetch → filter → scrape → combine in sequence."""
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
    job_ids: list[str] = Field(default_factory=list)  # If non-empty, only analyze posts from these datasets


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

    background_tasks.add_task(_run_analysis, data.project_id, data.steps, run_id, data.use_llm_topics, job_ids=data.job_ids)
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
# Modular Analysis Pipeline
# -------------------------------------------------------

@router.get("/pipeline-config/{project_id}")
def get_pipeline_config(project_id: int):
    """Return the modular pipeline config for a project."""
    from ...db.models import Project
    session = get_session()
    project = session.query(Project).get(project_id)
    if not project:
        session.close()
        raise HTTPException(404, "Project not found")
    raw = project.pipeline_config or "{}"
    session.close()
    try:
        return json_mod.loads(raw)
    except Exception:
        return {}


@router.put("/pipeline-config/{project_id}")
def save_pipeline_config(project_id: int, body: dict):
    """Save modular pipeline config for a project."""
    from ...db.models import Project
    from ...analysis.pipelines.contracts import PipelineConfig
    # Validate shape
    PipelineConfig(**body)
    session = get_session()
    project = session.query(Project).get(project_id)
    if not project:
        session.close()
        raise HTTPException(404, "Project not found")
    project.pipeline_config = json_mod.dumps(body)
    session.commit()
    session.close()
    return {"detail": "saved"}


@router.get("/pipeline-default-prompts/{project_id}")
def get_pipeline_default_prompts(project_id: int):
    """Return the default prompt text for each analysis type, given this project's context."""
    from ...db.models import Project
    from ...analysis.pipelines.contracts import PipelineConfig, AnalysisSpec
    from ...analysis.pipelines.builtin_llm import get_default_prompt

    session = get_session()
    project = session.query(Project).get(project_id)
    if not project:
        session.close()
        raise HTTPException(404, "Project not found")

    ctx = {
        "target_company": project.target_company or "",
        "target_aliases": project.get_target_aliases(),
        "competitors": project.get_competitors(),
        "competitor_aliases": project.get_competitor_aliases(),
        "aspect_categories": project.get_aspect_categories(),
        "analysis_guidance": project.analysis_guidance or "",
    }

    # Load current pipeline config to use real spec configs (dimensions, topics, etc.)
    raw_cfg = json_mod.loads(project.pipeline_config or "{}")
    config = PipelineConfig(**raw_cfg) if raw_cfg.get("analyses") else PipelineConfig()
    spec_map = {s.id: s for s in config.analyses}

    session.close()

    # Build default prompts for all analysis types
    from ...analysis.pipelines.contracts import AnalysisType
    all_types = [e.value for e in AnalysisType]
    prompts = {}
    for atype in all_types:
        spec = spec_map.get(atype, AnalysisSpec(id=atype, type=atype, enabled=True))
        prompts[atype] = get_default_prompt(spec, ctx)

    return {"prompts": prompts}


@router.get("/pipeline-prompt-preview/{project_id}")
def pipeline_prompt_preview(project_id: int):
    """Return the combined system prompt(s) that will be sent to the LLM, one per group."""
    from ...db.models import Project
    from ...analysis.pipelines.contracts import PipelineConfig, AnalysisSpec, AnalysisType
    from ...analysis.pipelines.builtin_llm import _build_system_prompt

    session = get_session()
    project = session.query(Project).get(project_id)
    if not project:
        session.close()
        raise HTTPException(404, "Project not found")

    raw_cfg = json_mod.loads(project.pipeline_config or "{}")
    config = PipelineConfig(**raw_cfg) if raw_cfg.get("analyses") else PipelineConfig()

    ctx = {
        "target_company": project.target_company or "",
        "target_aliases": project.get_target_aliases(),
        "competitors": project.get_competitors(),
        "competitor_aliases": project.get_competitor_aliases(),
        "aspect_categories": project.get_aspect_categories(),
        "analysis_guidance": project.analysis_guidance or "",
        "prompt_libraries": [lib.model_dump() for lib in config.prompt_libraries],
    }
    session.close()

    enabled_specs = {s.id: s for s in config.analyses if s.enabled}
    if not enabled_specs:
        return {"groups": []}

    groups = []
    for g in config.llm_groups:
        specs_in_group = [enabled_specs[sid] for sid in g.analyses if sid in enabled_specs]
        if not specs_in_group:
            continue
        prompt = _build_system_prompt(specs_in_group, ctx)
        groups.append({
            "group_id": g.id,
            "model": g.model,
            "analyses": [s.id for s in specs_in_group],
            "system_prompt": prompt,
        })
    return {"groups": groups}


class PipelineRunRequest(BaseModel):
    project_id: int
    run_name: str = ""
    use_preview: bool = False  # Use fetched preview data instead of scraped DB posts
    sample_size: int = 0  # 0 = all threads; >0 = random sample of N threads
    continue_run_id: int = 0  # If >0, skip threads already analyzed in this run
    job_ids: list[str] = Field(default_factory=list)  # If non-empty, only analyze posts from these datasets


@router.post("/run-pipeline")
def trigger_pipeline_run(data: PipelineRunRequest, background_tasks: BackgroundTasks):
    """Trigger the modular analysis pipeline for a project."""
    from ...db.models import AnalysisRun, Project
    session = get_session()
    project = session.query(Project).get(data.project_id)
    if not project:
        session.close()
        raise HTTPException(404, "Project not found")

    raw_cfg = project.pipeline_config or "{}"
    try:
        cfg = json_mod.loads(raw_cfg)
    except Exception:
        cfg = {}
    if not cfg.get("analyses"):
        session.close()
        raise HTTPException(400, "No analyses configured. Set up pipeline config first.")

    run_count = session.query(AnalysisRun).filter_by(project_id=data.project_id).count()
    run_name = data.run_name or f"Pipeline #{run_count + 1}"

    log_file = DATA_DIR / "logs" / f"pipeline_{data.project_id}.log"
    log_file.parent.mkdir(parents=True, exist_ok=True)

    run = AnalysisRun(
        project_id=data.project_id,
        name=run_name,
        status="pending",
        steps=json_mod.dumps(["pipeline"]),
        config_snapshot=raw_cfg,
        log_file=str(log_file),
    )
    session.add(run)
    session.commit()
    run_id = run.id
    session.close()

    # Clear log
    if log_file.exists():
        log_file.write_text("", encoding="utf-8")

    # Status file
    status_file = DATA_DIR / "logs" / f"pipeline_{data.project_id}_status.json"
    status_file.write_text(json_mod.dumps({
        "step": None, "state": "starting", "run_id": run_id,
        "run_name": run_name, "progress": 0, "total": 0,
    }), encoding="utf-8")

    background_tasks.add_task(_run_modular_pipeline, data.project_id, run_id, data.use_preview, sample_size=data.sample_size, continue_run_id=data.continue_run_id, job_ids=data.job_ids)
    return {"detail": "pipeline started", "run_id": run_id, "run_name": run_name}


class CombinedRunRequest(BaseModel):
    project_id: int
    run_name: str = ""
    classic_steps: list[str] = Field(default_factory=lambda: ["sentiment", "keywords", "topics", "summarize"])
    use_llm_topics: bool = False
    use_preview: bool = False
    sample_size: int = 0
    continue_run_id: int = 0
    job_ids: list[str] = Field(default_factory=list)  # If non-empty, only analyze posts from these datasets


@router.post("/run-combined")
def trigger_combined_run(data: CombinedRunRequest, background_tasks: BackgroundTasks):
    """Trigger modular pipeline + classic analysis as a single AnalysisRun."""
    from ...db.models import AnalysisRun, Project, Topic
    import json as json_std

    session = get_session()
    project = session.query(Project).get(data.project_id)
    if not project:
        session.close()
        raise HTTPException(404, "Project not found")

    raw_cfg = project.pipeline_config or "{}"
    try:
        cfg = json_mod.loads(raw_cfg)
    except Exception:
        cfg = {}
    has_pipeline = bool(cfg.get("analyses"))
    has_classic = len(data.classic_steps) > 0
    if not has_pipeline and not has_classic:
        session.close()
        raise HTTPException(400, "No analyses configured.")

    # Build combined steps list
    combined_steps = []
    if has_pipeline:
        combined_steps.append("pipeline")
    combined_steps.extend(data.classic_steps)

    # Build config snapshot (project config for classic + pipeline config)
    config_snap = {
        "target_company": project.target_company or "",
        "target_aliases": project.get_target_aliases(),
        "competitors": project.get_competitors(),
        "competitor_aliases": project.get_competitor_aliases(),
        "aspect_categories": project.get_aspect_categories(),
        "analysis_guidance": project.analysis_guidance or "",
        "pipeline_config": cfg if has_pipeline else {},
    }

    # Topic snapshot
    topics = session.query(Topic).filter_by(project_id=data.project_id).all()
    topic_snap = [
        {"id": t.id, "name": t.name, "source": t.source, "rules_json": t.rules_json, "group_name": t.group_name}
        for t in topics
    ]

    run_count = session.query(AnalysisRun).filter_by(project_id=data.project_id).count()
    run_name = data.run_name or f"Combined #{run_count + 1}"

    run = AnalysisRun(
        project_id=data.project_id,
        name=run_name,
        status="pending",
        steps=json_std.dumps(combined_steps),
        config_snapshot=json_std.dumps(config_snap),
        topic_snapshot=json_std.dumps(topic_snap),
        log_file="",
    )
    session.add(run)
    session.commit()
    run_id = run.id
    session.close()

    # Clear logs for fresh run
    for log_name in [f"pipeline_{data.project_id}.log", f"analysis_{data.project_id}.log"]:
        lf = DATA_DIR / "logs" / log_name
        if lf.exists():
            lf.write_text("", encoding="utf-8")

    # Write initial status files for both polling channels
    pipeline_status = DATA_DIR / "logs" / f"pipeline_{data.project_id}_status.json"
    pipeline_status.write_text(json_mod.dumps({
        "step": None, "state": "starting", "run_id": run_id,
        "run_name": run_name, "progress": 0, "total": 0,
    }), encoding="utf-8")

    analysis_status = DATA_DIR / "logs" / f"analysis_{data.project_id}_status.json"
    analysis_status.write_text(json_mod.dumps({
        "step": None, "state": "waiting", "steps": data.classic_steps,
        "completed_steps": [], "run_id": run_id, "run_name": run_name,
    }), encoding="utf-8")

    background_tasks.add_task(
        _run_combined_analysis, data.project_id, run_id,
        data.classic_steps, data.use_llm_topics,
        data.use_preview,
        has_pipeline, has_classic,
        data.sample_size, data.continue_run_id,
        data.job_ids,
    )
    return {"detail": "combined analysis started", "run_id": run_id, "run_name": run_name}


@router.get("/pipeline-status/{project_id}")
def get_pipeline_status(project_id: int):
    """Return current modular pipeline progress."""
    status_file = DATA_DIR / "logs" / f"pipeline_{project_id}_status.json"
    if not status_file.exists():
        return {"step": None, "state": "idle", "progress": 0, "total": 0}
    try:
        return json_mod.loads(status_file.read_text(encoding="utf-8"))
    except Exception:
        return {"step": None, "state": "idle", "progress": 0, "total": 0}


@router.get("/pipeline-logs/{project_id}")
def get_pipeline_logs(project_id: int, tail: int = Query(200, ge=1, le=5000)):
    """Return modular pipeline log lines."""
    log_file = DATA_DIR / "logs" / f"pipeline_{project_id}.log"
    if not log_file.exists():
        return {"lines": []}
    lines = log_file.read_text(encoding="utf-8").strip().split("\n")
    return {"lines": lines[-tail:] if len(lines) > tail else lines}


@router.get("/pipeline-results/{run_id}")
def get_pipeline_results(run_id: int):
    """Return ThreadAnalysisResult rows grouped by thread, with meta-analysis summary."""
    from ...db.models import ThreadAnalysisResult, RawPost
    session = get_session()
    rows = (
        session.query(ThreadAnalysisResult)
        .filter_by(analysis_run_id=run_id)
        .all()
    )
    # Build per-thread groups
    threads_map: dict = {}   # source_url -> {title, url, raw_post_id, analyses: [...]}
    type_counts: dict = {}   # analysis_type -> {ok, error}
    total_ok = 0
    total_err = 0
    # Aggregators for meta-analysis
    sentiments = []          # (label, score) tuples
    entities_seen: dict = {} # entity_name -> {count, total_score, roles: set}
    topics_seen: dict = {}   # tag -> count
    dimension_agg: dict = {} # dimension_name -> [scores]

    for r in rows:
        post = session.query(RawPost).get(r.raw_post_id) if r.raw_post_id and r.raw_post_id > 0 else None
        thread_title = post.title if post else ""
        thread_url = post.source_url if post else (r.source_url or "")
        thread_key = thread_url or f"post-{r.raw_post_id}"

        try:
            result_data = json_mod.loads(r.result_json) if r.result_json and r.result_json.strip() else {}
        except (json_mod.JSONDecodeError, ValueError):
            result_data = {}

        entry = {
            "id": r.id,
            "analysis_spec_id": r.analysis_spec_id,
            "analysis_type": r.analysis_type,
            "llm_group_id": r.llm_group_id,
            "model_used": r.model_used,
            "result": result_data,
            "error": r.error or "",
            "created_at": str(r.created_at),
        }

        if thread_key not in threads_map:
            # Resolve created_date: prefer TAR column, then RawPost
            _created_date = r.source_created_date if hasattr(r, 'source_created_date') and r.source_created_date else None
            if not _created_date and post and post.source_created_date:
                _created_date = str(post.source_created_date)
            threads_map[thread_key] = {
                "thread_title": thread_title,
                "thread_url": thread_url,
                "raw_post_id": r.raw_post_id,
                "created_date": str(_created_date) if _created_date else None,
                "subreddit": post.subreddit if post else "",
                "score": post.score if post else 0,
                "num_comments": post.num_comments if post else 0,
                "analyses": [],
            }
        threads_map[thread_key]["analyses"].append(entry)

        # Counts
        tc = type_counts.setdefault(r.analysis_type, {"ok": 0, "error": 0})
        if r.error:
            tc["error"] += 1
            total_err += 1
        else:
            tc["ok"] += 1
            total_ok += 1

        # --- Meta-analysis extraction ---
        if not r.error and result_data:
            _extract_meta(r.analysis_type, result_data, sentiments, entities_seen, topics_seen, dimension_agg)

    session.close()

    # Build thread list sorted by title
    threads = []
    for key, tdata in threads_map.items():
        threads.append({
            "thread_key": key,
            "thread_title": tdata["thread_title"],
            "thread_url": tdata["thread_url"],
            "raw_post_id": tdata["raw_post_id"],
            "created_date": tdata.get("created_date"),
            "subreddit": tdata.get("subreddit", ""),
            "analyses": tdata["analyses"],
            "analysis_count": len(tdata["analyses"]),
            "error_count": sum(1 for a in tdata["analyses"] if a["error"]),
        })
    threads.sort(key=lambda t: t["thread_title"].lower() if t["thread_title"] else t["thread_key"])

    # Build meta-analysis summary
    sentiment_dist = {}
    for label, _ in sentiments:
        sentiment_dist[label] = sentiment_dist.get(label, 0) + 1
    avg_sentiment = sum(sc for _, sc in sentiments) / len(sentiments) if sentiments else 0

    top_entities = sorted(entities_seen.items(), key=lambda x: x[1]["count"], reverse=True)[:20]
    top_entities_list = [
        {"name": name, "count": d["count"],
         "avg_score": round(d["total_score"] / d["count"], 2) if d["count"] else 0}
        for name, d in top_entities
    ]

    top_topics = sorted(topics_seen.items(), key=lambda x: x[1], reverse=True)[:20]
    top_topics_list = [{"tag": tag, "count": cnt} for tag, cnt in top_topics]

    dimension_summary = []
    for dname, scores in dimension_agg.items():
        dimension_summary.append({
            "name": dname,
            "avg_score": round(sum(scores) / len(scores), 2) if scores else 0,
            "count": len(scores),
        })
    dimension_summary.sort(key=lambda d: d["avg_score"], reverse=True)

    meta = {
        "total_threads": len(threads),
        "total_results": total_ok + total_err,
        "total_ok": total_ok,
        "total_errors": total_err,
        "type_counts": type_counts,
        "sentiment_distribution": sentiment_dist,
        "avg_sentiment_score": round(avg_sentiment, 3),
        "top_entities": top_entities_list,
        "top_topics": top_topics_list,
        "dimension_summary": dimension_summary,
    }

    return {"threads": threads, "meta": meta, "count": len(threads)}


def _extract_meta(analysis_type: str, result,
                  sentiments: list, entities_seen: dict,
                  topics_seen: dict, dimension_agg: dict):
    """Extract meta-analysis data from a single result dict."""
    if not isinstance(result, dict):
        return
    if analysis_type == "sentiment":
        # New schema: items array with source_type
        items = result.get("items") or []
        if items:
            for it in items:
                if not isinstance(it, dict):
                    continue
                if it.get("source_type") == "thread" and it.get("label"):
                    sentiments.append((it["label"], it.get("score", 0)))
        else:
            # Backward compat: old schema with thread_sentiment/post_sentiment
            ts = result.get("thread_sentiment") or result.get("post_sentiment") or {}
            if ts.get("label"):
                sentiments.append((ts["label"], ts.get("score", 0)))
    elif analysis_type == "identification":
        items = result.get("items") or []
        if items:
            for it in items:
                if not isinstance(it, dict):
                    continue
                for e in (it.get("entities") or []):
                    if not isinstance(e, dict):
                        continue
                    name = e.get("name", "")
                    if name:
                        d = entities_seen.setdefault(name, {"count": 0, "total_score": 0})
                        d["count"] += e.get("mentions", 1)
                for t in (it.get("topics") or []):
                    tag = t.get("tag") if isinstance(t, dict) else t
                    if tag:
                        topics_seen[tag] = topics_seen.get(tag, 0) + 1
        else:
            # Backward compat: old schema
            for elist_key in ("thread_entities", "post_entities"):
                for e in (result.get(elist_key) or []):
                    if not isinstance(e, dict):
                        continue
                    name = e.get("name", "")
                    if name:
                        d = entities_seen.setdefault(name, {"count": 0, "total_score": 0})
                        d["count"] += e.get("mentions", 1)
    elif analysis_type == "entity_sentiment":
        items = result.get("items") or []
        if items:
            for it in items:
                if not isinstance(it, dict):
                    continue
                name = it.get("entity", "")
                if name:
                    d = entities_seen.setdefault(name, {"count": 0, "total_score": 0})
                    d["count"] += 1
                    d["total_score"] += it.get("score", 0)
        else:
            # Backward compat: old schema
            for elist_key in ("thread_entity_sentiments", "post_entity_sentiments"):
                for e in (result.get(elist_key) or []):
                    if not isinstance(e, dict):
                        continue
                    name = e.get("entity", "")
                    if name:
                        d = entities_seen.setdefault(name, {"count": 0, "total_score": 0})
                        d["count"] += 1
                        d["total_score"] += e.get("score", 0)
    elif analysis_type == "topic_tagging":
        items = result.get("items") or []
        if items:
            for it in items:
                if not isinstance(it, dict):
                    continue
                tag = it.get("tag", "")
                if tag:
                    topics_seen[tag] = topics_seen.get(tag, 0) + 1
            # Also count topics referenced by flagged comments
            for fc in (result.get("flagged_comments") or []):
                if not isinstance(fc, dict):
                    continue
                for tag in (fc.get("topics") or []):
                    topic = tag.get("tag") if isinstance(tag, dict) else tag
                    if topic:
                        topics_seen[topic] = topics_seen.get(topic, 0) + 1
        else:
            # Backward compat: old schema
            for tlist_key in ("thread_topics", "post_topics"):
                for t in (result.get(tlist_key) or []):
                    tag = t.get("tag", "") if isinstance(t, dict) else t
                    if tag:
                        topics_seen[tag] = topics_seen.get(tag, 0) + 1
    elif analysis_type == "dimension":
        for dim in (result.get("dimensions") or []):
            if not isinstance(dim, dict):
                continue
            name = dim.get("name", "")
            if name and dim.get("score") is not None:
                dimension_agg.setdefault(name, []).append(dim["score"])


# -------------------------------------------------------
# Data explorer
# -------------------------------------------------------
def _compute_item_stage(url: str, fetched_set: set, index_map: dict, scraped_set: set) -> str:
    """Return per-item pipeline stage: discovered → fetched → irrelevant/relevant → scraped."""
    if url in scraped_set:
        return "scraped"
    f = index_map.get(url)
    if f is not None:
        return "relevant" if f.get("keep") else "irrelevant"
    if url in fetched_set:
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
    proj_id = _job_project_id(job_id)
    base = staging_path(job_id, proj_id)
    discovered_file = base / "discovered.jsonl"
    if not discovered_file.exists():
        return {"items": [], "total": 0, "page": page, "per_page": per_page, "stage_counts": {}}

    items = read_jsonl(discovered_file)

    # Build lookup maps from separate pipeline files
    fetched_file = base / "fetched.jsonl"
    fetched_items = read_jsonl(fetched_file) if fetched_file.exists() else []
    fetched_set = {it["url"] for it in fetched_items}
    fetched_map = {it["url"]: it for it in fetched_items}

    index_file = base / "filter_index.jsonl"
    index_items = read_jsonl(index_file) if index_file.exists() else []
    index_map = {r["url"]: r for r in index_items}

    scraped_file = base / "scraped.jsonl"
    scraped_set = {r["url"] for r in read_jsonl(scraped_file)} if scraped_file.exists() else set()

    # Enrich each item with stage + fetched data
    for it in items:
        url = it.get("url", "")
        it["stage"] = _compute_item_stage(url, fetched_set, index_map, scraped_set)
        # Merge fetched enrichment data for display
        ft = fetched_map.get(url)
        if ft:
            for key in ("body", "snippet", "author", "comments", "full_fetched"):
                if key in ft and key not in it:
                    it[key] = ft[key]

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
        f = index_map.get(it.get("url", ""), {})
        comments_list = it.get("comments", [])
        top_comments = [c.get("body", "") for c in comments_list[:20] if c.get("body")] if comments_list else []
        result.append({
            "url": it.get("url", ""),
            "title": it.get("title", ""),
            "snippet": (it.get("body") or it.get("snippet") or "")[:300],
            "body": it.get("body", ""),
            "top_comments": top_comments,
            "score": it.get("score", 0),
            "num_comments": it.get("num_comments", 0),
            "subreddit": it.get("subreddit", ""),
            "source_created_date": it.get("source_created_date"),
            "preview_fetched": it.get("url", "") in fetched_set,
            "full_fetched": it.get("full_fetched", False),
            "comments_complete": it.get("full_fetched", False),
            "num_comments_fetched": it.get("num_comments_fetched", 0),
            "stage": it["stage"],
            "relevance_score": f.get("confidence"),
            "relevance_reason": f.get("reason"),
        })

    return {"items": result, "total": total, "page": page, "per_page": per_page, "stage_counts": stage_counts}


# -------------------------------------------------------
# Log streaming
# -------------------------------------------------------
@router.get("/{job_id}/logs")
def get_job_logs(job_id: str, tail: int = Query(100, ge=1, le=5000)):
    """Return the last N lines of the job log file."""
    proj_id = _job_project_id(job_id)
    log_file = _job_log_path(job_id, proj_id)
    if not log_file.exists():
        return {"lines": [], "total": 0}
    lines = log_file.read_text(encoding="utf-8", errors="replace").splitlines()
    return {"lines": lines[-tail:], "total": len(lines)}


@router.get("/{job_id}/logs/stream")
async def stream_job_logs(job_id: str):
    """SSE endpoint that streams log lines in real-time."""
    proj_id = _job_project_id(job_id)
    log_file = _job_log_path(job_id, proj_id)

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
                manifest = read_manifest(job_id, proj_id)
                status = manifest.get("status", "") if manifest else ""
                if status in ("done", "failed", "discovered", "fetched", "filtered", "scraped"):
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


def _reddit_market_filter_kwargs(config: dict) -> dict:
    """Forward optional market guard settings to Reddit scrape phases."""
    config = config or {}
    return {
        "subreddit_allowlist": config.get("subreddit_allowlist") or config.get("allowed_subreddits") or [],
        "subreddit_blocklist": config.get("subreddit_blocklist") or config.get("blocked_subreddits") or [],
        "market_keywords": config.get("market_keywords") or config.get("market_terms") or [],
        "require_market_signal": bool(
            config.get("require_market_signal")
            or config.get("require_mx_signal")
            or config.get("require_market_keyword")
        ),
    }


def _run_discover(job_id: str, source_type: str, config: dict, project_id: int = None):
    """Background task: run discovery phase."""
    from ...scraping.base import get_cancel_event, clear_cancel_event, CancelledError
    jlog = _get_job_logger(job_id, project_id)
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
                max_pages=config.get("max_pages", 40),
                sort=config.get("sort", "new"),
                time_filter=config.get("time_filter", "all"),
                search_sort=config.get("search_sort", "relevance"),
                search_time_filter=config.get("search_time_filter", "year"),
                min_score=config.get("min_score", 0),
                min_comments=config.get("min_comments", 0),
                project_id=project_id,
                cartesian_mode=config.get("cartesian_mode", False),
                max_posts_per_search=config.get("max_posts_per_search", 0),
                date_from=config.get("date_from", ""),
                date_to=config.get("date_to", ""),
                **_reddit_market_filter_kwargs(config),
            )
            jlog.info(f"Discovery complete: {count} threads found")
            _update_job_db(job_id, status="discovered", phase="preview", total_discovered=count)
        else:
            raise ValueError(f"Unsupported source type: {source_type}")
    except CancelledError:
        jlog.info("Discovery cancelled by user — progress saved, you can resume later")
        manifest = read_manifest(job_id, project_id)
        found = manifest.get("total_discovered", 0) if manifest else 0
        _update_job_db(job_id, status="failed", total_discovered=found,
                       error_message="Discovery cancelled — can resume")
    except Exception as e:
        jlog.error(f"Discovery failed: {e}")
        manifest = read_manifest(job_id, project_id)
        found = manifest.get("total_discovered", 0) if manifest else 0
        _update_job_db(job_id, status="failed", total_discovered=found, error_message=str(e))
    finally:
        clear_cancel_event(job_id)
        _cleanup_job_logger(job_id)


def _restore_incremental_status(job_id: str, project_id: int,
                                return_status: str, return_phase: str,
                                total_discovered: int = None):
    """After an incremental phase completes, restore the job to the
    furthest-advanced status (either the return status or the phase's
    natural done status, whichever is farther along)."""
    phase_order = {"pending": 0, "discover": 1, "discovered": 2,
                   "fetch": 3, "fetched": 4, "filter": 5, "filtered": 6,
                   "scrape": 7, "scraped": 8, "combine": 9, "done": 10}
    status_to_phase = {"discovered": "fetch", "fetched": "filter",
                       "filtered": "scrape", "scraped": "combine", "done": "done"}
    return_rank = phase_order.get(return_status, 0)
    # Use the return status since it's the furthest we've been
    final_status = return_status
    final_phase = return_phase
    kwargs = {}
    if total_discovered is not None:
        kwargs["total_discovered"] = total_discovered
    _update_job_db(job_id, status=final_status, phase=final_phase, **kwargs)
    manifest = read_manifest(job_id, project_id) or {}
    manifest["status"] = final_status
    manifest["phase"] = final_phase
    manifest.pop("_incremental_return_status", None)
    manifest.pop("_incremental_return_phase", None)
    write_manifest(job_id, manifest, project_id)


def _run_incremental_discover(job_id: str, source_type: str, config: dict,
                              project_id: int, return_status: str, return_phase: str):
    """Background task: incremental discovery — only processes new sources."""
    from ...scraping.base import get_cancel_event, clear_cancel_event, CancelledError
    jlog = _get_job_logger(job_id, project_id)
    jlog.info(f"Starting incremental discovery: {source_type}")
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
                max_pages=config.get("max_pages", 40),
                sort=config.get("sort", "new"),
                time_filter=config.get("time_filter", "all"),
                search_sort=config.get("search_sort", "relevance"),
                search_time_filter=config.get("search_time_filter", "year"),
                min_score=config.get("min_score", 0),
                min_comments=config.get("min_comments", 0),
                project_id=project_id,
                cartesian_mode=config.get("cartesian_mode", False),
                max_posts_per_search=config.get("max_posts_per_search", 0),
                date_from=config.get("date_from", ""),
                date_to=config.get("date_to", ""),
                **_reddit_market_filter_kwargs(config),
            )
            jlog.info(f"Incremental discovery complete: {count} total threads")
            _restore_incremental_status(job_id, project_id, return_status,
                                        return_phase, total_discovered=count)
        else:
            raise ValueError(f"Unsupported source type: {source_type}")
    except CancelledError:
        jlog.info("Incremental discovery cancelled — progress saved")
        manifest = read_manifest(job_id, project_id)
        found = manifest.get("total_discovered", 0) if manifest else 0
        _update_job_db(job_id, status="failed", total_discovered=found,
                       error_message="Incremental discovery cancelled — can resume")
    except Exception as e:
        jlog.error(f"Incremental discovery failed: {e}")
        manifest = read_manifest(job_id, project_id)
        found = manifest.get("total_discovered", 0) if manifest else 0
        _update_job_db(job_id, status="failed", total_discovered=found, error_message=str(e))
    finally:
        clear_cancel_event(job_id)
        _cleanup_job_logger(job_id)


def _run_incremental_fetch(job_id: str, project_id: int,
                           return_status: str, return_phase: str):
    """Background task: fetch only new/unfetched discovered items."""
    from ...scraping.base import get_cancel_event, clear_cancel_event, CancelledError
    jlog = _get_job_logger(job_id, project_id)
    jlog.info("Starting incremental fetch — only new/unfetched items...")
    cancel_evt = get_cancel_event(job_id)

    try:
        config = _load_job_config(job_id)
        from ...scraping.reddit import RedditScraper
        workers = config.get("max_workers", 1)
        rate = config.get("rate_limit", 2.5)
        scraper = RedditScraper(rate_limit_seconds=rate, max_workers=workers,
                                cancel_event=cancel_evt)
        fetched = scraper.preview_threads(
            job_id=job_id, max_comments=config.get("max_comments", 10),
            project_id=project_id, fetch_top_n=0, fetch_full=config.get("fetch_full", False),
        )
        jlog.info(f"Incremental fetch complete: {fetched} total fetched")
        _restore_incremental_status(job_id, project_id, return_status, return_phase)
    except CancelledError:
        jlog.info("Incremental fetch cancelled — progress saved")
        _restore_incremental_status(job_id, project_id, return_status, return_phase)
    except Exception as e:
        jlog.error(f"Incremental fetch failed: {e}")
        _update_job_db(job_id, status="failed", error_message=str(e))
    finally:
        clear_cancel_event(job_id)
        _cleanup_job_logger(job_id)


def _run_incremental_filter(job_id: str, project_id: int, fresh: bool,
                            return_status: str, return_phase: str):
    """Background task: filter only new/unfiltered fetched items."""
    from ...scraping.base import get_cancel_event, clear_cancel_event, CancelledError
    jlog = _get_job_logger(job_id, project_id)
    jlog.info(f"Starting incremental filter (fresh={fresh})...")
    cancel_evt = get_cancel_event(job_id)

    try:
        config = _load_job_config(job_id)
        from ...scraping.reddit import RedditScraper
        scraper = RedditScraper(cancel_event=cancel_evt)
        relevant = scraper.filter_relevant(
            job_id=job_id, project_id=project_id,
            relevance_prompt=config.get("filter_prompt", ""),
            threshold=config.get("relevance_threshold", 0.5),
            extra_topics=config.get("filter_topics", []),
            filter_mode=config.get("filter_mode", "llm"),
            filter_keywords=config.get("filter_keywords", []),
            fresh=fresh,
        )
        jlog.info(f"Incremental filter complete: {relevant} total relevant")
        _restore_incremental_status(job_id, project_id, return_status, return_phase)
    except CancelledError:
        jlog.info("Incremental filter cancelled")
        _restore_incremental_status(job_id, project_id, return_status, return_phase)
    except Exception as e:
        jlog.error(f"Incremental filter failed: {e}")
        _update_job_db(job_id, status="failed", error_message=str(e))
    finally:
        clear_cancel_event(job_id)
        _cleanup_job_logger(job_id)


def _run_incremental_scrape(job_id: str, project_id: int,
                            return_status: str, return_phase: str):
    """Background task: scrape only new/unscraped filtered items."""
    from ...scraping.base import get_cancel_event, clear_cancel_event, CancelledError
    jlog = _get_job_logger(job_id, project_id)
    jlog.info("Starting incremental scrape...")
    cancel_evt = get_cancel_event(job_id)

    try:
        config = _load_job_config(job_id)
        from ...scraping.reddit import RedditScraper
        workers = config.get("max_workers", 1)
        rate = config.get("rate_limit", 2.5)
        scraper = RedditScraper(rate_limit_seconds=rate, max_workers=workers,
                                cancel_event=cancel_evt)
        scraped = scraper.scrape_full(job_id=job_id, project_id=project_id)
        jlog.info(f"Incremental scrape complete: {scraped} total kept")
        _restore_incremental_status(job_id, project_id, return_status, return_phase)
    except CancelledError:
        jlog.info("Incremental scrape cancelled — progress saved")
        _restore_incremental_status(job_id, project_id, return_status, return_phase)
    except Exception as e:
        jlog.error(f"Incremental scrape failed: {e}")
        _update_job_db(job_id, status="failed", error_message=str(e))
    finally:
        clear_cancel_event(job_id)
        _cleanup_job_logger(job_id)


def _run_incremental_all(job_id: str, project_id: int):
    """Background task: run incremental fetch → filter → scrape → combine."""
    from ...scraping.base import get_cancel_event, clear_cancel_event, CancelledError
    jlog = _get_job_logger(job_id, project_id)
    jlog.info("Starting incremental pipeline: fetch → filter → scrape → combine")
    cancel_evt = get_cancel_event(job_id)

    try:
        config = _load_job_config(job_id)
        from ...scraping.reddit import RedditScraper
        workers = config.get("max_workers", 1)
        rate = config.get("rate_limit", 2.5)

        def _set_incr_all_phase(status, phase):
            _update_job_db(job_id, status=status, phase=phase)
            m = read_manifest(job_id, project_id) or {}
            m["status"] = status
            m["phase"] = phase
            write_manifest(job_id, m, project_id)

        # Fetch
        _set_incr_all_phase("fetching", "fetch")
        scraper = RedditScraper(rate_limit_seconds=rate, max_workers=workers,
                                cancel_event=cancel_evt)
        fetch_full = config.get("fetch_full", False)
        fetched = scraper.preview_threads(
            job_id=job_id, max_comments=config.get("max_comments", 10),
            project_id=project_id, fetch_top_n=0,
            fetch_full=fetch_full,
        )
        jlog.info(f"Fetch done: {fetched} total")

        if fetch_full:
            # Full Fetch: bypass filter/scrape, auto-combine all items
            jlog.info("Full Fetch mode — bypassing filter/scrape/combine, writing directly to DB...")
            _auto_combine_full_fetch(job_id, project_id, jlog, config)
        else:
            # Filter
            _set_incr_all_phase("filtering", "filter")
            scraper2 = RedditScraper(cancel_event=cancel_evt)
            relevant = scraper2.filter_relevant(
                job_id=job_id, project_id=project_id,
                relevance_prompt=config.get("filter_prompt", ""),
                threshold=config.get("relevance_threshold", 0.5),
                extra_topics=config.get("filter_topics", []),
                filter_mode=config.get("filter_mode", "llm"),
                filter_keywords=config.get("filter_keywords", []),
                fresh=False,
            )
            jlog.info(f"Filter done: {relevant} relevant")

            # Scrape
            _set_incr_all_phase("scraping", "scrape")
            scraper3 = RedditScraper(rate_limit_seconds=rate, max_workers=workers,
                                     cancel_event=cancel_evt)
            scraped = scraper3.scrape_full(job_id=job_id, project_id=project_id)
            jlog.info(f"Scrape done: {scraped} total kept")

            # Combine
            _set_incr_all_phase("combining", "combine")
            scraper4 = RedditScraper(cancel_event=cancel_evt)
            combined = scraper4.combine(
                job_id=job_id, project_id=project_id,
                confidence_threshold=config.get("relevance_threshold", 0.5),
                **_reddit_market_filter_kwargs(config),
            )
            jlog.info(f"Combine done: {combined} posts in DB")
            _set_incr_all_phase("done", "done")
            _update_job_db(job_id, total_scraped=combined)

    except CancelledError:
        jlog.info("Incremental pipeline cancelled — progress saved")
        _update_job_db(job_id, status="done", phase="done")
    except Exception as e:
        jlog.error(f"Incremental pipeline failed: {e}")
        _update_job_db(job_id, status="failed", error_message=str(e))
    finally:
        clear_cancel_event(job_id)
        _cleanup_job_logger(job_id)


def _run_preview(job_id: str, project_id: int = None):
    """Background task: fetch content of each discovered thread."""
    from ...scraping.base import get_cancel_event, clear_cancel_event, CancelledError
    jlog = _get_job_logger(job_id, project_id)
    jlog.info("Starting fetch phase — downloading full post body and top comments for each thread...")
    _update_job_db(job_id, status="fetching", phase="fetch")
    cancel_evt = get_cancel_event(job_id)

    try:
        config = _load_job_config(job_id)
        from ...scraping.reddit import RedditScraper
        workers = config.get("max_workers", 1)
        rate = config.get("rate_limit", 2.5)
        scraper = RedditScraper(rate_limit_seconds=rate, max_workers=workers,
                                cancel_event=cancel_evt)
        fetch_full = config.get("fetch_full", False)
        fetched = scraper.preview_threads(job_id=job_id, max_comments=config.get("max_comments", 10),
                                            project_id=project_id,
                                            fetch_top_n=config.get("fetch_top_n", 0),
                                            fetch_full=fetch_full)
        jlog.info(f"Fetch complete: {fetched} threads fetched")

        if fetch_full:
            # Full Fetch mode: bypass Filter, Scrape, Combine — go straight to done
            jlog.info("Full Fetch mode — bypassing filter/scrape/combine, writing directly to DB...")
            _auto_combine_full_fetch(job_id, project_id, jlog, config)
        else:
            _update_job_db(job_id, status="fetched", phase="filter")
    except CancelledError:
        jlog.info("Fetch cancelled by user — progress saved, you can resume later")
        _update_job_db(job_id, status="discovered", error_message="")
    except Exception as e:
        jlog.error(f"Fetch failed: {e}")
        _update_job_db(job_id, status="failed", error_message=str(e))
    finally:
        clear_cancel_event(job_id)
        _cleanup_job_logger(job_id)


def _auto_combine_full_fetch(job_id: str, project_id: int, jlog, config: dict = None):
    """After a full-fetch, skip filter/scrape and combine all fetched items
    directly into the DB + raw files."""
    from datetime import datetime, timezone as _tz

    sdir = staging_path(job_id, project_id)
    fetched_file = sdir / "fetched.jsonl"
    index_file = sdir / "filter_index.jsonl"
    meta_file = sdir / "filter_index.meta.json"

    fetched_items = read_jsonl(fetched_file) if fetched_file.exists() else []
    if not fetched_items:
        jlog.warning("No fetched items to combine")
        _update_job_db(job_id, status="done", phase="done", total_scraped=0)
        return

    # Create keep-all filter_index so combine() can read it
    now = datetime.now(_tz.utc).isoformat()
    entries = []
    for item in fetched_items:
        entries.append({
            "url": item["url"],
            "title": item.get("title", ""),
            "snippet": item.get("snippet", ""),
            "keep": True,
            "confidence": 1.0,
            "method": "full_fetch",
            "reason": "Full Fetch — filter bypassed, all items included",
            "keyword_matches": [],
        })
    write_jsonl(index_file, entries)

    meta = {
        "mode": "full_fetch",
        "threshold": 0,
        "keywords": [],
        "prompt": "",
        "topics": [],
        "started_at": now,
        "completed_at": now,
        "total_items": len(entries),
        "total_kept": len(entries),
    }
    meta_file.write_text(json_mod.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")

    # Update manifest to reflect filter skip
    manifest = read_manifest(job_id, project_id) or {}
    manifest["total_relevant"] = len(entries)

    # Now run combine directly
    jlog.info(f"Auto-combining {len(entries)} full-fetched items into DB...")
    _update_job_db(job_id, status="combining", phase="combine")
    manifest["status"] = "combining"
    manifest["phase"] = "combine"
    write_manifest(job_id, manifest, project_id)

    from ...scraping.reddit import RedditScraper
    scraper = RedditScraper()
    combined = scraper.combine(
        job_id=job_id, project_id=project_id,
        confidence_threshold=0,
        **_reddit_market_filter_kwargs(config or _load_job_config(job_id)),
    )
    jlog.info(f"Auto-combine complete: {combined} posts written to DB")
    _update_job_db(job_id, total_relevant=len(entries), total_scraped=combined,
                   status="done", phase="done")


def _run_filter(job_id: str, project_id: int, fresh: bool = False):
    """Background task: run relevance filter (keyword/LLM/combined)."""
    from ...scraping.base import get_cancel_event, clear_cancel_event, CancelledError
    jlog = _get_job_logger(job_id, project_id)
    jlog.info(f"Starting filter phase (fresh={fresh})...")
    _update_job_db(job_id, status="filtering", phase="filter")
    cancel_evt = get_cancel_event(job_id)

    try:
        config = _load_job_config(job_id)
        from ...scraping.reddit import RedditScraper
        scraper = RedditScraper(cancel_event=cancel_evt)
        relevant = scraper.filter_relevant(
            job_id=job_id, project_id=project_id,
            relevance_prompt=config.get("filter_prompt", ""),
            threshold=config.get("relevance_threshold", 0.5),
            extra_topics=config.get("filter_topics", []),
            filter_mode=config.get("filter_mode", "llm"),
            filter_keywords=config.get("filter_keywords", []),
            fresh=fresh,
        )
        jlog.info(f"Filter complete: {relevant} relevant threads")
        _update_job_db(job_id, total_relevant=relevant, status="filtered", phase="scrape")
    except CancelledError:
        jlog.info("Filter cancelled by user")
        _update_job_db(job_id, status="fetched")
    except Exception as e:
        jlog.error(f"Filter failed: {e}")
        _update_job_db(job_id, status="failed", error_message=str(e))
    finally:
        clear_cancel_event(job_id)
        _cleanup_job_logger(job_id)


def _run_scrape(job_id: str, project_id: int = None):
    """Background task: scrape incremental comments for incomplete threads."""
    from ...scraping.base import get_cancel_event, clear_cancel_event, CancelledError
    jlog = _get_job_logger(job_id, project_id)
    jlog.info("Starting incremental scrape phase...")
    _update_job_db(job_id, status="scraping", phase="scrape")
    cancel_evt = get_cancel_event(job_id)

    try:
        config = _load_job_config(job_id)
        from ...scraping.reddit import RedditScraper
        workers = config.get("max_workers", 1)
        rate = config.get("rate_limit", 2.5)
        scraper = RedditScraper(rate_limit_seconds=rate, max_workers=workers,
                                cancel_event=cancel_evt)
        scraped = scraper.scrape_full(job_id=job_id, project_id=project_id)
        jlog.info(f"Scrape complete: {scraped} total kept items")
        _update_job_db(job_id, total_scraped=scraped, status="scraped", phase="combine")
    except CancelledError:
        jlog.info("Scrape cancelled by user — progress saved, you can resume later")
        _update_job_db(job_id, status="filtered")
    except Exception as e:
        jlog.error(f"Scrape failed: {e}")
        _update_job_db(job_id, status="failed", error_message=str(e))
    finally:
        clear_cancel_event(job_id)
        _cleanup_job_logger(job_id)


def _run_combine(job_id: str, project_id: int = None):
    """Background task: combine filtered data into raw files + DB."""
    from ...scraping.base import get_cancel_event, clear_cancel_event, CancelledError
    jlog = _get_job_logger(job_id, project_id)
    jlog.info("Starting combine phase — merging data into DB + raw files...")
    _update_job_db(job_id, status="combining", phase="combine")
    cancel_evt = get_cancel_event(job_id)

    try:
        config = _load_job_config(job_id)
        from ...scraping.reddit import RedditScraper
        scraper = RedditScraper(cancel_event=cancel_evt)
        combined = scraper.combine(
            job_id=job_id, project_id=project_id,
            confidence_threshold=config.get("relevance_threshold", 0.5),
            **_reddit_market_filter_kwargs(config),
        )
        jlog.info(f"Combine complete: {combined} posts written to DB")
        _update_job_db(job_id, total_scraped=combined, status="done", phase="done")
    except CancelledError:
        jlog.info("Combine cancelled by user")
        _update_job_db(job_id, status="scraped")
    except Exception as e:
        jlog.error(f"Combine failed: {e}")
        _update_job_db(job_id, status="failed", error_message=str(e))
    finally:
        clear_cancel_event(job_id)
        _cleanup_job_logger(job_id)


def _run_full_pipeline(job_id: str, source_type: str, config: dict, project_id: int):
    """Run discover → fetch → filter → scrape → combine sequentially."""
    jlog = _get_job_logger(job_id, project_id)
    jlog.info("Starting full pipeline (discover → fetch → filter → scrape → combine)...")

    _run_discover(job_id, source_type, config, project_id)
    manifest = read_manifest(job_id, project_id)
    if manifest and manifest.get("status") == "error":
        return

    _run_preview(job_id, project_id)
    # Full Fetch auto-combines and goes straight to done — skip remaining phases
    db_session = get_session()
    db_job = db_session.query(ScrapeJob).get(job_id)
    if db_job and db_job.status == "done":
        db_session.close()
        jlog.info("Full pipeline complete (full fetch mode — filter/scrape/combine bypassed).")
        _cleanup_job_logger(job_id)
        return
    db_session.close()
    manifest = read_manifest(job_id, project_id)
    if manifest and manifest.get("status") == "error":
        return

    _run_filter(job_id, project_id)
    manifest = read_manifest(job_id, project_id)
    if manifest and manifest.get("status") == "error":
        return

    _run_scrape(job_id, project_id)
    manifest = read_manifest(job_id, project_id)
    if manifest and manifest.get("status") == "error":
        return

    _run_combine(job_id, project_id)
    jlog.info("Full pipeline complete.")


def _resolve_prefilter_post_ids(project_id: int) -> set[int] | None:
    """Resolve pipeline prefilters to a set of allowed RawPost IDs.

    Returns None if no prefilters are configured (= allow all posts).
    Returns a set of post IDs if prefilters are active.
    """
    from ...db.models import Project, ThreadTag as ThreadTagModel
    from ...analysis.pipelines.contracts import PipelineConfig

    session = get_session()
    project = session.query(Project).get(project_id)
    if not project or not project.pipeline_config:
        session.close()
        return None

    try:
        raw_cfg = json_mod.loads(project.pipeline_config)
        config = PipelineConfig(**raw_cfg)
    except Exception:
        session.close()
        return None

    if not config.prefilters:
        session.close()
        return None

    # Each prefilter produces a set of passing post IDs; thread must pass ALL prefilters
    passing_all = None
    for pf in config.prefilters:
        if not pf.tag_ids:
            continue
        threshold = pf.threshold if pf.threshold is not None else 0.5

        if pf.match_mode == "all":
            # Thread must match ALL tags in this prefilter
            pf_passing = None
            for tid in pf.tag_ids:
                matched = set(
                    tt.raw_post_id for tt in
                    session.query(ThreadTagModel).filter(
                        ThreadTagModel.tag_definition_id == tid,
                        ThreadTagModel.score >= threshold,
                    ).all()
                )
                pf_passing = matched if pf_passing is None else (pf_passing & matched)
            if pf_passing is None:
                pf_passing = set()
        else:
            # "any" mode — thread matches if ANY tag in this prefilter matches
            pf_passing = set(
                tt.raw_post_id for tt in
                session.query(ThreadTagModel).filter(
                    ThreadTagModel.tag_definition_id.in_(pf.tag_ids),
                    ThreadTagModel.score >= threshold,
                ).all()
            )

        passing_all = pf_passing if passing_all is None else (passing_all & pf_passing)

    session.close()
    return passing_all


def _run_analysis(project_id: int, steps: list[str], run_id: int = None, use_llm_topics: bool = True, skip_run_update: bool = False, job_ids: list[str] = None):
    """Run analysis steps sequentially with per-project logging."""
    import logging
    from ...analysis.sentiment import _build_project_context
    from ...db.models import AnalysisRun, RawPost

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
        if not run_id or skip_run_update:
            return
        s = get_session()
        ar = s.query(AnalysisRun).get(run_id)
        if ar:
            ar.status = status
            if error:
                ar.error_detail = error
            elif status in ("running", "done"):
                ar.error_detail = ""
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

        # Resolve prefilters to a set of allowed post IDs (None = no filter)
        allowed_post_ids = _resolve_prefilter_post_ids(project_id)
        if allowed_post_ids is not None:
            alog.info(f"Prefilter active: {len(allowed_post_ids)} posts pass all prefilters")

        # If job_ids specified, further restrict to posts from those datasets
        if job_ids:
            s2 = get_session()
            job_post_ids = set(
                rp.id for rp in s2.query(RawPost.id).filter(RawPost.scrape_job_id.in_(job_ids)).all()
            )
            s2.close()
            if allowed_post_ids is not None:
                allowed_post_ids = allowed_post_ids & job_post_ids
            else:
                allowed_post_ids = job_post_ids
            alog.info(f"Dataset filter active: {len(allowed_post_ids)} posts from {len(job_ids)} selected dataset(s)")

        if "sentiment" in steps:
            _write_status("sentiment", "running")
            alog.info(f"Running sentiment analysis for project {project_id} (run {run_id})...")
            from ...analysis.sentiment import analyze_posts
            analyze_posts(project_id, aspect_categories=aspects, project_context=ctx, analysis_run_id=run_id, allowed_post_ids=allowed_post_ids)
            completed_steps.append("sentiment")
            _write_status("sentiment", "done")
            alog.info("Sentiment analysis complete.")

        if "keywords" in steps:
            _write_status("keywords", "running")
            alog.info("Running keyword extraction...")
            from ...analysis.comention import extract_keywords
            extract_keywords(project_id=project_id, analysis_run_id=run_id, allowed_post_ids=allowed_post_ids)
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
            classify_posts_llm(project_id, project_context=ctx, analysis_run_id=run_id, allowed_post_ids=allowed_post_ids)
            completed_steps.append("topics")
            _write_status("topics", "done")
            alog.info("Topic classification complete.")

        if "summarize" in steps:
            _write_status("summarize", "running")
            alog.info(f"Running summarization for project {project_id}...")
            from ...analysis.summarization import run_full_summarization
            run_full_summarization(project_id, project_context=ctx, analysis_run_id=run_id, allowed_post_ids=allowed_post_ids)
            completed_steps.append("summarize")
            _write_status("summarize", "done")
            alog.info("Summarization complete.")

        _write_status("all", "done", "Analysis pipeline complete.")
        _update_run("done")
        _cache_capabilities(run_id)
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


def _run_combined_analysis(
    project_id: int, run_id: int,
    classic_steps: list[str], use_llm_topics: bool,
    use_preview: bool,
    has_pipeline: bool, has_classic: bool,
    sample_size: int = 0, continue_run_id: int = 0,
    job_ids: list[str] = None,
):
    """Background task: run modular pipeline then classic analysis as one AnalysisRun."""
    from ...db.models import AnalysisRun

    def _update_combined_run(status: str, error: str = ""):
        s = get_session()
        ar = s.query(AnalysisRun).get(run_id)
        if ar:
            ar.status = status
            if error:
                ar.error_detail = error
            elif status in ("running", "done"):
                ar.error_detail = ""
            if status == "done":
                ar.completed_at = datetime.now(timezone.utc)
            s.commit()
        s.close()

    _update_combined_run("running")

    try:
        # Phase 1: modular pipeline (skip_run_update so it doesn't set done/failed on the shared run)
        if has_pipeline:
            _run_modular_pipeline(project_id, run_id, use_preview, skip_run_update=True, sample_size=sample_size, continue_run_id=continue_run_id, job_ids=job_ids)
            # Check if pipeline failed
            pipeline_status_file = DATA_DIR / "logs" / f"pipeline_{project_id}_status.json"
            if pipeline_status_file.exists():
                ps = json_mod.loads(pipeline_status_file.read_text(encoding="utf-8"))
                if ps.get("state") == "failed":
                    _update_combined_run("failed", ps.get("detail", "Pipeline failed"))
                    return

        # Phase 2: classic analysis
        if has_classic and classic_steps:
            _run_analysis(project_id, classic_steps, run_id, use_llm_topics, skip_run_update=True, job_ids=job_ids)
            # Check if classic failed
            analysis_status_file = DATA_DIR / "logs" / f"analysis_{project_id}_status.json"
            if analysis_status_file.exists():
                a_s = json_mod.loads(analysis_status_file.read_text(encoding="utf-8"))
                if a_s.get("state") == "failed":
                    _update_combined_run("failed", a_s.get("detail", "Classic analysis failed"))
                    return

        _update_combined_run("done")
    except Exception as e:
        _update_combined_run("failed", str(e))


def _run_modular_pipeline(project_id: int, run_id: int, use_preview: bool = False, skip_run_update: bool = False, sample_size: int = 0, continue_run_id: int = 0, job_ids: list[str] = None):
    """Background task: run the modular analysis pipeline."""
    import logging as _logging
    from ...db.models import (
        AnalysisRun, Project, RawPost, ThreadAnalysisResult,
    )
    from ...analysis.pipelines.contracts import (
        PipelineConfig, ThreadInput, CommentInput,
    )
    from ...analysis.pipelines.orchestrator import run_pipeline
    # Ensure builtin is registered
    from ...analysis.pipelines import builtin_llm as _  # noqa: F401

    log_file = DATA_DIR / "logs" / f"pipeline_{project_id}.log"
    log_file.parent.mkdir(parents=True, exist_ok=True)

    plog = _logging.getLogger(f"pipeline.{project_id}")
    plog.setLevel(_logging.DEBUG)
    for h in plog.handlers[:]:
        plog.removeHandler(h)
    fh = _logging.FileHandler(str(log_file), mode="a", encoding="utf-8")
    fh.setLevel(_logging.DEBUG)
    fh.setFormatter(_logging.Formatter("%(asctime)s [%(levelname)s] %(message)s", datefmt="%H:%M:%S"))
    plog.addHandler(fh)

    # Attach to sub-loggers
    for ns in ["src.analysis.pipelines.builtin_llm", "src.analysis.pipelines.orchestrator", "src.llm.gpt_tools"]:
        sub = _logging.getLogger(ns)
        sub.setLevel(_logging.DEBUG)
        sub.addHandler(fh)

    status_file = DATA_DIR / "logs" / f"pipeline_{project_id}_status.json"

    def _write_status(state: str, progress: int = 0, total: int = 0, detail: str = ""):
        status_file.write_text(json_mod.dumps({
            "state": state, "progress": progress, "total": total,
            "detail": detail, "run_id": run_id,
            "timestamp": str(datetime.now(timezone.utc)),
        }), encoding="utf-8")

    def _update_run(status: str, error: str = ""):
        if skip_run_update:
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
        _write_status("loading")

        session = get_session()
        project = session.query(Project).get(project_id)
        if not project:
            raise RuntimeError("Project not found")

        # Parse pipeline config
        raw_cfg = json_mod.loads(project.pipeline_config or "{}")
        config = PipelineConfig(**raw_cfg)

        # Build project context
        project_context = {
            "target_company": project.target_company or "",
            "target_aliases": project.get_target_aliases(),
            "competitors": project.get_competitors(),
            "competitor_aliases": project.get_competitor_aliases(),
            "aspect_categories": project.get_aspect_categories(),
            "analysis_guidance": project.analysis_guidance or "",
            "prompt_libraries": [lib.model_dump() for lib in config.prompt_libraries],
        }

        # Load threads - either from DB (scraped) or from preview files (fetched)
        # Filter jobs if job_ids specified
        _selected_jobs = project.scrape_jobs
        if job_ids:
            _jid_set = set(job_ids)
            _selected_jobs = [j for j in _selected_jobs if j.id in _jid_set]
            plog.info(f"Job filter active: {len(_selected_jobs)} of {len(project.scrape_jobs)} datasets selected")

        threads = []
        if use_preview:
            # Load from fetched.jsonl across selected project jobs
            plog.info("Using fetched data from staging files...")
            for job in _selected_jobs:
                fetched_file = staging_path(job.id, project_id) / "fetched.jsonl"
                if not fetched_file.exists():
                    continue
                fetched = read_jsonl(fetched_file)
                plog.info(f"  Job {job.id}: {len(fetched)} fetched items")
                for it in fetched:
                    # Load structured comments (always available from fetch)
                    comments = []
                    if it.get("comments"):
                        for c in it["comments"][:50]:
                            comments.append(CommentInput(
                                comment_id=c.get("id", c.get("comment_id", "")),
                                parent_id=c.get("parent_id", ""),
                                author=c.get("author", ""),
                                body=c.get("body", ""),
                                score=c.get("score", 0),
                                depth=c.get("depth", 0),
                            ))
                    # Resolve created_date: prefer ISO string, fall back to utc timestamp
                    _created = it.get("source_created_date")
                    if not _created and it.get("source_created_utc"):
                        try:
                            from datetime import datetime as _dt, timezone as _tz
                            _created = _dt.fromtimestamp(it["source_created_utc"], tz=_tz.utc).isoformat()
                        except (ValueError, TypeError, OSError):
                            pass

                    threads.append(ThreadInput(
                        thread_id=it.get("url", str(len(threads))),
                        source_url=it.get("url", ""),
                        subreddit=it.get("subreddit", ""),
                        title=it.get("title", ""),
                        body=it.get("body", "") or it.get("snippet", ""),
                        snippet=it.get("snippet", ""),
                        author=it.get("author", ""),
                        score=it.get("score", 0),
                        num_comments=it.get("num_comments", 0),
                        created_date=_created,
                        comments=comments,
                    ))
            plog.info(f"Total preview threads: {len(threads)}")
        else:
            # Load from DB (scraped posts)
            posts = session.query(RawPost).filter(
                RawPost.scrape_job_id.in_(
                    [j.id for j in _selected_jobs]
                )
            ).all()
            plog.info(f"Loaded {len(posts)} posts from DB for project {project_id}")

            for post in posts:
                # Try to load comments from raw file
                comments = []
                if post.file_path:
                    try:
                        import os
                        full_path = os.path.join(
                            os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(__file__)))),
                            post.file_path,
                        )
                        if os.path.exists(full_path):
                            with open(full_path, "r", encoding="utf-8") as f:
                                raw_text = f.read().strip()
                            raw_data = {}
                            if raw_text:
                                try:
                                    raw_data = json_mod.loads(raw_text)
                                except Exception:
                                    raw_rows = [
                                        json_mod.loads(line)
                                        for line in raw_text.splitlines()
                                        if line.strip()
                                    ]
                                    raw_data = next(
                                        (
                                            row for row in reversed(raw_rows)
                                            if row.get("source_url") == post.source_url
                                            or row.get("source_id") == (post.source_url or "").rstrip("/").split("/")[-1]
                                        ),
                                        raw_rows[-1] if raw_rows else {},
                                    )
                            for c in raw_data.get("comments", []):
                                comments.append(CommentInput(
                                    comment_id=c.get("comment_id", c.get("id", "")),
                                    parent_id=c.get("parent_id", ""),
                                    author=c.get("author", ""),
                                    body=c.get("body", ""),
                                    score=c.get("score", 0),
                                    depth=c.get("depth", 0),
                                ))
                    except Exception as e:
                        plog.warning(f"Could not load comments for post {post.id}: {e}")

                threads.append(ThreadInput(
                    thread_id=str(post.id),
                    source_url=post.source_url or "",
                    subreddit=post.subreddit or "",
                    title=post.title or "",
                    body=post.snippet or "",
                    snippet=post.snippet or "",
                    author=post.author or "",
                    score=post.score or 0,
                    num_comments=post.num_comments or 0,
                    created_date=str(post.source_created_date) if post.source_created_date else None,
                    comments=comments,
                ))

        # --- Continue mode: exclude threads already analyzed in a previous run ---
        if continue_run_id:
            already_analyzed = set()
            cont_session = get_session()
            rows = cont_session.query(ThreadAnalysisResult.raw_post_id, ThreadAnalysisResult.source_url).filter_by(
                analysis_run_id=continue_run_id
            ).all()
            for row in rows:
                if row.raw_post_id:
                    already_analyzed.add(str(row.raw_post_id))
                if row.source_url:
                    already_analyzed.add(row.source_url)
            cont_session.close()
            before = len(threads)
            threads = [t for t in threads if t.thread_id not in already_analyzed and t.source_url not in already_analyzed]
            plog.info(f"Continue from run {continue_run_id}: {before} → {len(threads)} threads (skipped {before - len(threads)} already analyzed)")

        # --- Sample mode: randomly pick N threads ---
        if sample_size > 0 and len(threads) > sample_size:
            import random
            threads = random.sample(threads, sample_size)
            plog.info(f"Sampled {sample_size} threads from available pool")

        if not threads:
            raise RuntimeError("No posts found" + (" in preview data" if use_preview else " for this project"))

        session.close()
        plog.info(f"Built {len(threads)} thread inputs, running pipeline '{config.pipeline}'...")
        _write_status("running", 0, len(threads))

        # Create output directory for this run's persisted LLM data
        run_output_dir = DATA_DIR / "logs" / "pipeline_runs" / str(run_id)
        run_output_dir.mkdir(parents=True, exist_ok=True)

        # Persist thread_id → created_date mapping for later querying
        thread_dates = {}
        for t in threads:
            if t.created_date:
                thread_dates[t.thread_id] = t.created_date
        if thread_dates:
            dates_file = run_output_dir / "thread_dates.json"
            if dates_file.exists():
                try:
                    existing_dates = json_mod.loads(dates_file.read_text(encoding="utf-8"))
                    if isinstance(existing_dates, dict):
                        existing_dates.update(thread_dates)
                        thread_dates = existing_dates
                except Exception:
                    pass
            dates_file.write_text(json_mod.dumps(thread_dates), encoding="utf-8")
            plog.info(f"Persisted {len(thread_dates)} thread dates to {dates_file}")

        # Progress callback
        def on_progress(done: int, total: int):
            _write_status("running", done, total, f"Analyzed {done}/{total} threads")

        # Run pipeline
        outputs = run_pipeline(
            config, threads,
            project_context=project_context,
            on_progress=on_progress,
            output_dir=run_output_dir,
        )

        # ── Persist parsed ThreadOutputs to JSONL before DB storage ──
        outputs_file = run_output_dir / "thread_outputs.jsonl"
        try:
            mode = "a" if continue_run_id and outputs_file.exists() else "w"
            with open(outputs_file, mode, encoding="utf-8") as of:
                for out in outputs:
                    of.write(out.model_dump_json() + "\n")
            plog.info(f"Persisted {len(outputs)} parsed thread outputs to {outputs_file}")
        except Exception as e:
            plog.error(f"Failed to persist thread outputs: {e}")

        # Store results
        plog.info(f"Pipeline complete, storing {len(outputs)} thread results...")
        _write_status("saving", len(threads), len(threads))

        session = get_session()
        spec_map = {s.id: s for s in config.analyses if s.enabled}
        group_map = {}
        for g in config.llm_groups:
            for sid in g.analyses:
                group_map[sid] = (g.id, g.model)

        # Build thread_id → created_date lookup for persisting on rows
        thread_date_lookup = {}
        for t in threads:
            if t.created_date:
                thread_date_lookup[t.thread_id] = t.created_date

        saved = 0
        for out in outputs:
            # Resolve raw_post_id: integer for DB mode, 0 for preview mode
            post_id = 0
            source_url = out.thread_id if use_preview else ""
            if not use_preview:
                try:
                    post_id = int(out.thread_id)
                except (ValueError, TypeError):
                    pass
                # Look up source_url from the post
                if post_id:
                    _post = session.query(RawPost).get(post_id)
                    source_url = _post.source_url if _post else ""

            # Resolve created date from the thread input
            created_date_str = thread_date_lookup.get(out.thread_id, "")

            for spec_id, result_data in out.results.items():
                if result_data is None:
                    continue  # LLM indicated thread not relevant to this analysis
                spec = spec_map.get(spec_id)
                gid, model = group_map.get(spec_id, (0, "unknown"))
                row = ThreadAnalysisResult(
                    analysis_run_id=run_id,
                    raw_post_id=post_id,
                    source_url=source_url,
                    source_created_date=created_date_str,
                    analysis_spec_id=spec_id,
                    analysis_type=spec.type if spec else "unknown",
                    llm_group_id=gid,
                    model_used=model,
                    result_json=json_mod.dumps(result_data) if not isinstance(result_data, str) else result_data,
                )
                session.add(row)
                saved += 1

            for spec_id, err in out.errors.items():
                spec = spec_map.get(spec_id)
                gid, model = group_map.get(spec_id, (0, "unknown"))
                row = ThreadAnalysisResult(
                    analysis_run_id=run_id,
                    raw_post_id=post_id,
                    source_url=source_url,
                    source_created_date=created_date_str,
                    analysis_spec_id=spec_id,
                    analysis_type=spec.type if spec else "unknown",
                    llm_group_id=gid,
                    model_used=model,
                    error=err,
                )
                session.add(row)
                saved += 1

            # Commit per-thread to avoid losing all results on a late error
            if saved % 20 == 0:
                session.commit()

        session.commit()
        session.close()

        _write_status("done", len(threads), len(threads), "Pipeline complete")
        _update_run("done")
        _cache_capabilities(run_id)
        plog.info(f"Pipeline run {run_id} complete: {len(outputs)} threads analyzed")

    except Exception as e:
        plog.error(f"Pipeline failed: {e}")
        _write_status("failed", detail=str(e))
        _update_run("failed", str(e))
    finally:
        plog.removeHandler(fh)
        for ns in ["src.analysis.pipelines.builtin_llm", "src.analysis.pipelines.orchestrator", "src.llm.gpt_tools"]:
            sub = _logging.getLogger(ns)
            try:
                sub.removeHandler(fh)
            except Exception:
                pass
        fh.close()


# -------------------------------------------------------
#  Meta-Analysis Endpoints
# -------------------------------------------------------

class MetaRequest(BaseModel):
    project_id: int
    run_id: int


def _collect_run_results(run_id: int, analysis_types: list[str] | None = None) -> list[dict]:
    """Load ThreadAnalysisResult rows for a run, parsed.
    If analysis_types is given, only load those types (much faster for large runs)."""
    from ...db.models import ThreadAnalysisResult
    session = get_session()
    q = session.query(ThreadAnalysisResult).filter_by(analysis_run_id=run_id)
    if analysis_types:
        q = q.filter(ThreadAnalysisResult.analysis_type.in_(analysis_types))
    rows = q.all()
    results = []
    for r in rows:
        try:
            rd = json_mod.loads(r.result_json) if r.result_json and r.result_json.strip() else {}
        except Exception:
            rd = {}
        if not isinstance(rd, dict):
            rd = {}
        results.append({
            "source_url": r.source_url,
            "analysis_type": r.analysis_type,
            "analysis_spec_id": r.analysis_spec_id,
            "result": rd,
            "error": r.error or "",
        })
    session.close()
    return results


# ------------------------------------------------------------------
#  Meta-Analysis Prompt Registry
# ------------------------------------------------------------------

META_PROMPT_DEFAULTS: dict[str, dict] = {
    "summarize": {
        "label": "Cross-Thread Summarization",
        "prompts": {
            "system": "You are an expert analyst. Summarize findings concisely.",
        },
    },
    "comparison": {
        "label": "Comparison Context",
        "prompts": {
            "system": "You are an expert analyst. Produce concise comparison summaries.",
        },
    },
    "tag_consolidate": {
        "label": "Tag Consolidation",
        "prompts": {
            "system": "You are a taxonomy expert. Consolidate tag lists into clean, well-organized categories.",
        },
    },
    "keyword_cleanup": {
        "label": "Keyword / Phrase Cleanup",
        "prompts": {
            "system": "You are a data quality expert. Clean up keyword extraction results by removing noise.",
        },
    },
    "sentiment_cluster": {
        "label": "Sentiment Clustering",
        "prompts": {
            "stage1_system": "You are a thematic clustering expert. Return only JSON.",
            "stage2_system": (
                "You write direct, concise sentiment summaries. "
                "Never start with 'This cluster' or 'This group'. Go straight to the substance."
            ),
        },
    },
    "comention_pairs": {
        "label": "Co-Mention Pair Comparison",
        "prompts": {
            "system": (
                "You are an expert analyst comparing how two entities are discussed "
                "together in social media. Be direct, specific, and concise."
            ),
        },
    },
    "dimension_cells": {
        "label": "Dimension Cell Summaries",
        "prompts": {
            "system": (
                "You summarize dimension analysis cells in max 3 bullet points. "
                "Be crisp. Each bullet: 1 sentence max. Cite [post:ID] references."
            ),
        },
    },
    "dimension_cell_tags": {
        "label": "Dimension Cell Tags",
        "prompts": {
            "system": (
                "You are a tagging assistant. For each post excerpt, assign 1-3 short "
                "topic tags (2-4 words each) that describe the specific issue or theme "
                "the post raises about the entity in the given dimension. "
                "Tags should be entity-specific -- focus on what the post says about "
                "THIS entity, even if other entities are mentioned. "
                "Return a JSON array of objects."
            ),
        },
    },
    "entity_consolidate": {
        "label": "Entity Name Consolidation",
        "prompts": {
            "system": (
                "You are a named-entity resolution expert. "
                "Consolidate variant entity name spellings into canonical forms."
            ),
        },
    },
    "dimension_consolidate": {
        "label": "Dimension Name Consolidation",
        "prompts": {
            "system": "You are a data cleanup expert. Map messy dimension names to canonical names.",
        },
    },
}


def _get_meta_prompt(project_id: int, meta_type: str, prompt_key: str) -> str:
    """Return the prompt override for a meta-analysis type/slot, or the default."""
    from ...db.models import Project
    session = get_session()
    try:
        project = session.query(Project).get(project_id)
        if project and project.meta_prompts:
            try:
                overrides = json_mod.loads(project.meta_prompts)
            except Exception:
                overrides = {}
            val = overrides.get(meta_type, {}).get(prompt_key, "").strip()
            if val:
                return val
    finally:
        session.close()
    return META_PROMPT_DEFAULTS.get(meta_type, {}).get("prompts", {}).get(prompt_key, "")


@router.get("/meta-analysis/prompts/{project_id}")
def get_meta_prompts(project_id: int):
    """Return default + overridden prompts for all meta-analysis types."""
    from ...db.models import Project
    session = get_session()
    try:
        project = session.query(Project).get(project_id)
        overrides = {}
        if project and project.meta_prompts:
            try:
                overrides = json_mod.loads(project.meta_prompts)
            except Exception:
                overrides = {}
    finally:
        session.close()

    result = {}
    for meta_type, info in META_PROMPT_DEFAULTS.items():
        slots = {}
        for key, default_val in info["prompts"].items():
            override_val = overrides.get(meta_type, {}).get(key, "").strip()
            slots[key] = {
                "default": default_val,
                "override": override_val,
                "active": override_val if override_val else default_val,
            }
        result[meta_type] = {"label": info["label"], "prompts": slots}
    return result


@router.put("/meta-analysis/prompts/{project_id}")
def save_meta_prompts(project_id: int, body: dict):
    """Save meta-analysis prompt overrides. Body: {meta_type: {slot: text}}."""
    from ...db.models import Project
    session = get_session()
    try:
        project = session.query(Project).get(project_id)
        if not project:
            raise HTTPException(404, "Project not found")
        # Validate keys
        clean = {}
        for meta_type, slots in body.items():
            if meta_type not in META_PROMPT_DEFAULTS:
                continue
            valid_slots = META_PROMPT_DEFAULTS[meta_type]["prompts"]
            slot_data = {}
            for key, val in slots.items():
                if key in valid_slots and isinstance(val, str):
                    stripped = val.strip()
                    # Only store non-empty overrides that differ from default
                    if stripped and stripped != valid_slots[key]:
                        slot_data[key] = stripped
            if slot_data:
                clean[meta_type] = slot_data
        project.meta_prompts = json_mod.dumps(clean, ensure_ascii=False)
        session.commit()
        return {"saved": True, "overrides": clean}
    except HTTPException:
        raise
    except Exception as e:
        session.rollback()
        raise HTTPException(500, str(e))
    finally:
        session.close()


@router.post("/meta-analysis/summarize")
def meta_summarize(req: MetaRequest):
    """Summarize findings across all threads for a pipeline run."""
    from ...llm.gpt_config import azure_api_5_4_mini
    from ...llm.gpt_tools import get_client, run_gpt, parse_json_string

    results = _collect_run_results(req.run_id)
    if not results:
        raise HTTPException(404, "No results found for this run")

    # Build condensed summaries per analysis type
    type_summaries = {}
    for r in results:
        if r["error"] or not r["result"]:
            continue
        atype = r["analysis_type"]
        if atype not in type_summaries:
            type_summaries[atype] = []
        # Truncate individual results to keep under token limit
        snippet = json_mod.dumps(r["result"], ensure_ascii=False)[:600]
        type_summaries[atype].append(snippet)

    # Cap each type to ~50 samples for prompt size
    for k in type_summaries:
        type_summaries[k] = type_summaries[k][:50]

    prompt_parts = ["Summarize the following analysis results across multiple threads.\n"
                    "Provide a concise summary for each analysis type.\n"
                    "Return JSON: {\"summaries\": {\"<analysis_type>\": \"<summary text>\", ...}}\n\n"]
    for atype, snippets in type_summaries.items():
        prompt_parts.append(f"## {atype} ({len(snippets)} samples)\n")
        for s in snippets[:30]:
            prompt_parts.append(s + "\n")
        prompt_parts.append("\n")

    sys_prompt = _get_meta_prompt(req.project_id, "summarize", "system")
    client = get_client(azure_api_5_4_mini)
    model = azure_api_5_4_mini["deployment"]
    raw = run_gpt(client, model, [
        {"role": "system", "content": sys_prompt},
        {"role": "user", "content": "\n".join(prompt_parts)},
    ], response_type="json", max_tokens=8000)

    parsed = parse_json_string(raw, client, model) if raw else {}
    summaries = parsed.get("summaries", {}) if isinstance(parsed, dict) else {}

    # Save to disk
    out_dir = DATA_DIR / "logs" / "meta_analysis" / str(req.run_id)
    out_dir.mkdir(parents=True, exist_ok=True)
    out_file = out_dir / "summary_v2.json"
    out_file.write_text(json_mod.dumps({"summaries": summaries, "run_id": req.run_id}, ensure_ascii=False, indent=2), encoding="utf-8")

    return {"summaries": summaries, "saved_as": f"meta_analysis/{req.run_id}/summary_v2.json"}


@router.post("/meta-analysis/comparison-context")
def meta_comparison_context(req: MetaRequest):
    """For each pairwise winner, summarize WHY across threads."""
    from ...llm.gpt_config import azure_api_5_4_mini
    from ...llm.gpt_tools import get_client, run_gpt, parse_json_string

    results = _collect_run_results(req.run_id, analysis_types=["pairwise_comparison"])
    # Collect pairwise comparisons
    comparisons = []
    for r in results:
        if r["analysis_type"] != "pairwise_comparison" or r["error"]:
            continue
        for c in (r["result"].get("comparisons") or []):
            comparisons.append(c)

    if not comparisons:
        return {"comparisons": [], "saved_as": None}

    # Group by pair+topic
    from collections import defaultdict
    pair_groups = defaultdict(list)
    for c in comparisons:
        pair_key = tuple(sorted([c.get("entity_a", ""), c.get("entity_b", "")]))
        # Support both new topics[] and old dimension string
        topic_list = c.get("topics") or []
        if not topic_list:
            topic_list = [c.get("dimension", "overall")]
        for topic in topic_list:
            pair_groups[(pair_key, topic)].append(c)

    # Build prompt
    prompt_parts = [
        "For each entity pair and topic below, multiple threads compared them. "
        "Summarize WHY the winner was preferred across threads. "
        "Return JSON: {\"comparisons\": [{\"entity_a\": \"...\", \"entity_b\": \"...\", "
        "\"topic\": \"...\", \"winner\": \"...\", \"context\": \"...why...\"}]}\n\n"
    ]
    for (pair, topic), comps in list(pair_groups.items())[:30]:
        a_wins = sum(1 for c in comps if c.get("winner") == pair[0])
        b_wins = sum(1 for c in comps if c.get("winner") == pair[1])
        winner = pair[0] if a_wins >= b_wins else pair[1]
        evidence = [c.get("evidence", "")[:200] for c in comps[:10] if c.get("evidence")]
        prompt_parts.append(f"## {pair[0]} vs {pair[1]} — {topic}\n"
                            f"Winner: {winner} ({a_wins} vs {b_wins})\n"
                            f"Evidence samples: {'; '.join(evidence[:5])}\n\n")

    sys_prompt = _get_meta_prompt(req.project_id, "comparison", "system")
    client = get_client(azure_api_5_4_mini)
    model = azure_api_5_4_mini["deployment"]
    raw = run_gpt(client, model, [
        {"role": "system", "content": sys_prompt},
        {"role": "user", "content": "\n".join(prompt_parts)},
    ], response_type="json", max_tokens=8000)

    parsed = parse_json_string(raw, client, model) if raw else {}
    comp_list = parsed.get("comparisons", []) if isinstance(parsed, dict) else []

    out_dir = DATA_DIR / "logs" / "meta_analysis" / str(req.run_id)
    out_dir.mkdir(parents=True, exist_ok=True)
    out_file = out_dir / "comparison_context_v2.json"
    out_file.write_text(json_mod.dumps({"comparisons": comp_list, "run_id": req.run_id}, ensure_ascii=False, indent=2), encoding="utf-8")

    return {"comparisons": comp_list, "saved_as": f"meta_analysis/{req.run_id}/comparison_context_v2.json"}


@router.post("/meta-analysis/tag-frequency")
def meta_tag_frequency(req: MetaRequest):
    """Step 1: Build a frequency table of all topic tags in the run."""
    results = _collect_run_results(req.run_id, analysis_types=["sentiment", "topic_tagging"])

    tag_counts: dict[str, int] = {}
    for r in results:
        if r["error"] or not r["result"]:
            continue
        if r["analysis_type"] == "sentiment":
            for it in (r["result"].get("items") or []):
                for t in (it.get("tags") or []):
                    tag_counts[t] = tag_counts.get(t, 0) + 1
        elif r["analysis_type"] == "topic_tagging":
            for it in (r["result"].get("items") or []):
                tag = it.get("tag", "")
                if tag:
                    tag_counts[tag] = tag_counts.get(tag, 0) + 1
            for fc in (r["result"].get("flagged_comments") or []):
                for t in (fc.get("topics") or []):
                    tag_counts[t] = tag_counts.get(t, 0) + 1

    freq = sorted(tag_counts.items(), key=lambda x: -x[1])
    result = {
        "total_unique": len(freq),
        "total_mentions": sum(c for _, c in freq),
        "frequency": [{"tag": t, "count": c} for t, c in freq],
    }
    # Cache to disk
    out_dir = DATA_DIR / "logs" / "meta_analysis" / str(req.run_id)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "tag_frequency.json").write_text(
        json_mod.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    return result


class TagConsolidateRequest(MetaRequest):
    frequency: list[dict] = Field(default_factory=list, description="[{tag, count}] — frequency table from step 1")
    target_categories: int = Field(15, description="Target number of consolidated categories")
    context_hint: str = Field("", description="Optional domain context hint for the LLM")


@router.post("/meta-analysis/tag-consolidate")
def meta_tag_consolidate(req: TagConsolidateRequest):
    """Step 2: LLM suggests consolidated categories from the frequency table.
    Returns categories only — mapping is done in step 3 (tag-map)."""
    from ...llm.gpt_config import azure_api_5_4_mini
    from ...llm.gpt_tools import get_client, run_gpt, parse_json_string

    freq = req.frequency
    if not freq:
        return {"error": "No frequency data provided. Run tag-frequency first."}

    sys_prompt = _get_meta_prompt(req.project_id, "tag_consolidate", "system")
    client = get_client(azure_api_5_4_mini)
    model = azure_api_5_4_mini["deployment"]

    freq_lines = "\n".join(f"  {item['tag']}: {item['count']} mentions" for item in freq)

    cat_prompt = (
        "You are a taxonomy expert consolidating topic tags from social media analysis.\n\n"
        f"Below is a frequency table of {len(freq)} tags:\n{freq_lines}\n\n"
        f"Create approximately {req.target_categories} high-level categories that could cover ALL these tags.\n"
        "Guidelines:\n"
        "- Each category name should be short, clear, snake_case\n"
        "- Merge near-duplicates and synonyms into one category\n"
        "- Very rare tags can be grouped under a relevant broader category\n"
        "- Keep important high-frequency tags as their own category when they are distinct\n"
        "- Include an 'other' category for tags that don't fit anywhere else\n"
    )
    if req.context_hint:
        cat_prompt += f"- Domain context: {req.context_hint}\n"
    cat_prompt += (
        "\nReturn JSON:\n{\n"
        '  "categories": [{"name": "category_name", "description": "what this category covers"}]\n'
        "}\n"
    )
    raw = run_gpt(client, model, [
        {"role": "system", "content": sys_prompt},
        {"role": "user", "content": cat_prompt},
    ], response_type="json", max_tokens=8000)
    parsed = parse_json_string(raw, client, model) if raw else {}
    categories = parsed.get("categories", []) if isinstance(parsed, dict) else []

    result = {
        "categories": categories,
        "new_category_count": len(categories),
        "original_tag_count": len(freq),
    }
    # Cache to disk
    out_dir = DATA_DIR / "logs" / "meta_analysis" / str(req.run_id)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "tag_categories.json").write_text(
        json_mod.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    return result


# --- Step 3: Tag mapping (async with progress) ---
import threading as _threading
_tag_map_progress: dict[int, dict] = {}  # run_id -> {state, done, total, mappings, categories}
_tag_map_lock = _threading.Lock()


class TagMapRequest(MetaRequest):
    frequency: list[dict] = Field(default_factory=list, description="[{tag, count}] from step 1")
    categories: list[dict] = Field(default_factory=list, description="[{name, description}] from step 2")


@router.post("/meta-analysis/tag-map")
def meta_tag_map(req: TagMapRequest, background_tasks: BackgroundTasks):
    """Step 3: Map all tags to categories in batched LLM calls (runs in background)."""
    if not req.categories:
        return {"error": "No categories provided. Run tag-consolidate first."}
    if not req.frequency:
        return {"error": "No frequency data provided."}

    all_tags = [item["tag"] for item in req.frequency]
    with _tag_map_lock:
        _tag_map_progress[req.run_id] = {
            "state": "running", "done": 0, "total": len(all_tags),
            "mappings": [], "categories": req.categories,
        }
    background_tasks.add_task(
        _run_tag_mapping, req.run_id, req.project_id,
        all_tags, req.categories, req.frequency,
    )
    return {"state": "running", "total": len(all_tags)}


@router.get("/meta-analysis/tag-map-progress/{run_id}")
def tag_map_progress(run_id: int):
    """Poll mapping progress."""
    with _tag_map_lock:
        return _tag_map_progress.get(run_id, {"state": "idle", "done": 0, "total": 0})


@router.get("/meta-analysis/tag-consolidation-cache/{run_id}")
def tag_consolidation_cache(run_id: int):
    """Load cached results from previous steps 1-3 (if any exist on disk)."""
    cache_dir = DATA_DIR / "logs" / "meta_analysis" / str(run_id)
    result: dict = {}
    for key, fname in [("frequency", "tag_frequency.json"),
                       ("categories", "tag_categories.json"),
                       ("mappings", "tag_consolidation.json")]:
        fpath = cache_dir / fname
        if fpath.exists():
            try:
                result[key] = json_mod.loads(fpath.read_text(encoding="utf-8"))
            except Exception:
                pass
    return result


def _run_tag_mapping(run_id: int, project_id: int, all_tags: list[str],
                     categories: list[dict], frequency: list[dict]):
    """Background task: map tags to categories in batches."""
    from ...llm.gpt_config import azure_api_5_4_mini
    from ...llm.gpt_tools import get_client, run_gpt, parse_json_string

    client = get_client(azure_api_5_4_mini)
    model = azure_api_5_4_mini["deployment"]
    cat_names = [c["name"] for c in categories]
    cat_list_str = ", ".join(cat_names)

    MAPPING_BATCH = 150
    mappings = []
    progress = _tag_map_progress[run_id]

    for i in range(0, len(all_tags), MAPPING_BATCH):
        batch_tags = all_tags[i:i + MAPPING_BATCH]
        tag_list_str = "\n".join(f"  - {t}" for t in batch_tags)
        map_prompt = (
            f"Map each tag below to exactly one of these categories: {cat_list_str}\n\n"
            f"Tags to map:\n{tag_list_str}\n\n"
            'Return JSON:\n{"mappings": [{"original": "tag_name", "new_category": "category_name"}]}\n'
            "Include ALL tags. Use ONLY the category names listed above."
        )
        try:
            raw_map = run_gpt(client, model, [
                {"role": "system", "content": "You are a taxonomy expert. Map each tag to the best matching category."},
                {"role": "user", "content": map_prompt},
            ], response_type="json", max_tokens=max(20000, len(batch_tags) * 60))
            parsed_map = parse_json_string(raw_map, client, model) if raw_map else {}
            batch_mappings = parsed_map.get("mappings", []) if isinstance(parsed_map, dict) else []
            mappings.extend(batch_mappings)
        except Exception as e:
            import logging
            logging.getLogger(__name__).error(f"Tag mapping batch error: {e}")
        progress["done"] = min(i + MAPPING_BATCH, len(all_tags))
        progress["mappings"] = mappings

    # Catch any tags the LLM missed — assign to 'other'
    mapped_tags = {m.get("original") for m in mappings}
    other_cat = next((c["name"] for c in categories if "other" in c["name"].lower()), cat_names[-1])
    for tag in all_tags:
        if tag not in mapped_tags:
            mappings.append({"original": tag, "new_category": other_cat})

    # Save to disk
    out_dir = DATA_DIR / "logs" / "meta_analysis" / str(run_id)
    out_dir.mkdir(parents=True, exist_ok=True)
    out_file = out_dir / "tag_consolidation.json"
    payload = {
        "categories": categories,
        "mappings": mappings,
        "target_categories": len(categories),
        "original_tag_count": len(all_tags),
        "new_category_count": len(categories),
        "run_id": run_id,
    }
    out_file.write_text(json_mod.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    progress["state"] = "done"
    progress["mappings"] = mappings


class TagApplyRequest(MetaRequest):
    mappings: list[dict] = Field(default_factory=list, description="[{original, new_category}] — mapping from step 3")


@router.post("/meta-analysis/tag-apply")
def meta_tag_apply(req: TagApplyRequest):
    """Step 4: Apply tag consolidation mappings to ThreadAnalysisResult rows in the DB.
    Adds a 'consolidated_tag' key alongside the original 'tag' — originals are never overwritten.
    Sets has_consolidated_tags=1 on the AnalysisRun so the dashboard knows to use consolidated tags."""
    from ...db.models import ThreadAnalysisResult, AnalysisRun

    # If no mappings in request, try loading from disk cache
    raw_mappings = req.mappings
    if not raw_mappings:
        cache_file = DATA_DIR / "logs" / "meta_analysis" / str(req.run_id) / "tag_consolidation.json"
        if cache_file.exists():
            try:
                cached = json_mod.loads(cache_file.read_text(encoding="utf-8"))
                raw_mappings = cached.get("mappings", [])
            except Exception:
                pass
    if not raw_mappings:
        return {"error": "No mappings provided and no cached mappings found. Run steps 2-3 first."}

    # Build lookup: original_tag → new_category
    tag_map = {}
    for m in raw_mappings:
        orig = m.get("original", "")
        new_cat = m.get("new_category", "")
        if orig and new_cat:
            tag_map[orig] = new_cat

    if not tag_map:
        return {"error": "No valid mappings provided."}

    session = get_session()
    try:
        rows = session.query(ThreadAnalysisResult).filter_by(analysis_run_id=req.run_id).filter(
            ThreadAnalysisResult.analysis_type.in_(["topic_tagging", "sentiment"])
        ).all()

        updated = 0
        for row in rows:
            try:
                result = json_mod.loads(row.result_json) if row.result_json else {}
            except Exception:
                continue
            if not isinstance(result, dict):
                continue

            changed = False
            if row.analysis_type == "topic_tagging":
                for it in (result.get("items") or []):
                    old_tag = it.get("tag", "")
                    if old_tag in tag_map:
                        it["consolidated_tag"] = tag_map[old_tag]
                        changed = True
                for fc in (result.get("flagged_comments") or []):
                    orig_topics = fc.get("topics") or []
                    consolidated = [tag_map.get(t, t) for t in orig_topics]
                    if consolidated != orig_topics:
                        fc["consolidated_topics"] = consolidated
                        changed = True
            elif row.analysis_type == "sentiment":
                for it in (result.get("items") or []):
                    old_tags = it.get("tags") or []
                    consolidated = [tag_map.get(t, t) for t in old_tags]
                    if consolidated != old_tags:
                        it["consolidated_tags"] = consolidated
                        changed = True

            if changed:
                row.result_json = json_mod.dumps(result, ensure_ascii=False)
                updated += 1

        # Set the flag on the AnalysisRun
        run = session.query(AnalysisRun).get(req.run_id)
        if run:
            run.has_consolidated_tags = 1

        session.commit()

        # Save record of what was applied
        out_dir = DATA_DIR / "logs" / "meta_analysis" / str(req.run_id)
        out_dir.mkdir(parents=True, exist_ok=True)
        out_file = out_dir / "tag_apply_log.json"
        out_file.write_text(json_mod.dumps({
            "mappings_applied": len(tag_map),
            "rows_updated": updated,
            "total_rows": len(rows),
            "run_id": req.run_id,
        }, ensure_ascii=False, indent=2), encoding="utf-8")

        return {
            "mappings_applied": len(tag_map),
            "rows_updated": updated,
            "total_rows": len(rows),
        }
    except Exception as e:
        session.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        session.close()


@router.post("/meta-analysis/tag-cleanup")
def meta_tag_cleanup(req: MetaRequest):
    """Legacy endpoint — use tag-frequency → tag-consolidate → tag-apply instead.
    Kept for backward compat. Collects tags and does a simple dedup pass."""
    from ...llm.gpt_config import azure_api_5_4_mini
    from ...llm.gpt_tools import get_client, run_gpt, parse_json_string

    results = _collect_run_results(req.run_id, analysis_types=["sentiment", "topic_tagging"])

    # Collect all tags from sentiment and topic_tagging
    all_tags = set()
    for r in results:
        if r["error"] or not r["result"]:
            continue
        if r["analysis_type"] == "sentiment":
            for it in (r["result"].get("items") or []):
                for t in (it.get("tags") or []):
                    all_tags.add(t)
        elif r["analysis_type"] == "topic_tagging":
            for it in (r["result"].get("items") or []):
                tag = it.get("tag", "")
                if tag:
                    all_tags.add(tag)
            for fc in (r["result"].get("flagged_comments") or []):
                for t in (fc.get("topics") or []):
                    all_tags.add(t)

    if not all_tags:
        return {"mappings": [], "merged_count": 0, "renamed_count": 0, "saved_as": None}

    sorted_tags = sorted(all_tags)
    prompt = (
        "You are given a list of tags used to categorize social media discussions about banking.\n"
        "Clean up and consolidate these tags:\n"
        "1. Merge near-duplicates (e.g. 'mobile_banking' and 'mobile banking' → 'mobile_banking')\n"
        "2. Standardize naming (snake_case, lowercase)\n"
        "3. Remove overly vague tags (e.g. 'other')\n\n"
        f"Tags ({len(sorted_tags)}):\n{', '.join(sorted_tags)}\n\n"
        "Return JSON: {\"mappings\": [{\"original\": \"old_tag\", \"cleaned\": \"new_tag\", \"action\": \"keep|merge|rename|remove\"}]}\n"
        "Include ALL tags — even ones that stay the same (action='keep')."
    )

    client = get_client(azure_api_5_4_mini)
    model = azure_api_5_4_mini["deployment"]
    raw = run_gpt(client, model, [
        {"role": "system", "content": "You are a data quality expert. Clean up tag taxonomies."},
        {"role": "user", "content": prompt},
    ], response_type="json", max_tokens=8000)

    parsed = parse_json_string(raw, client, model) if raw else {}
    mappings = parsed.get("mappings", []) if isinstance(parsed, dict) else []

    merged_count = sum(1 for m in mappings if m.get("action") == "merge")
    renamed_count = sum(1 for m in mappings if m.get("action") == "rename")

    out_dir = DATA_DIR / "logs" / "meta_analysis" / str(req.run_id)
    out_dir.mkdir(parents=True, exist_ok=True)
    out_file = out_dir / "tag_cleanup_v2.json"
    out_file.write_text(json_mod.dumps({
        "mappings": mappings, "merged_count": merged_count,
        "renamed_count": renamed_count, "run_id": req.run_id,
    }, ensure_ascii=False, indent=2), encoding="utf-8")

    return {
        "mappings": mappings, "merged_count": merged_count,
        "renamed_count": renamed_count,
        "saved_as": f"meta_analysis/{req.run_id}/tag_cleanup_v2.json",
    }


@router.post("/meta-analysis/backfill-dates")
def meta_backfill_dates(req: MetaRequest):
    """Retroactively patch source_created_date on ThreadAnalysisResult rows.

    Matches thread URLs against every available date source:
    1. thread_dates.json persisted during the pipeline run
    2. All staging discovered.jsonl files (source_created_date + source_created_utc)
    3. RawPost table (by source_url match)
    No LLM calls — pure data matching.
    """
    import re as _re
    from datetime import datetime as _dt, timezone as _tz
    from ...db.models import ThreadAnalysisResult, AnalysisRun, RawPost, ScrapeJob

    def _norm(url):
        if not url:
            return ""
        url = _re.sub(r'^https?://(old|www|new)\.reddit\.com', '', url)
        return url.rstrip('/').lower()

    session = get_session()
    try:
        # 1. Find all distinct URLs in this run that are missing dates
        all_rows = (
            session.query(ThreadAnalysisResult)
            .filter_by(analysis_run_id=req.run_id)
            .all()
        )
        missing_rows = [r for r in all_rows if not r.source_created_date]
        already_have = sum(1 for r in all_rows if r.source_created_date)

        if not missing_rows:
            return {
                "patched": 0, "already_had": already_have, "still_missing": 0,
                "message": "All rows already have dates."
            }

        # Collect URLs needing dates
        urls_needing = set()
        for r in missing_rows:
            urls_needing.add(_norm(r.source_url or ""))
        urls_needing.discard("")

        # --- Build date index from all sources ---
        date_index = {}  # normalized_url -> date_string

        # Source 1: thread_dates.json
        dates_file = DATA_DIR / "logs" / "pipeline_runs" / str(req.run_id) / "thread_dates.json"
        if dates_file.exists():
            try:
                raw = json_mod.loads(dates_file.read_text(encoding="utf-8"))
                for url, ds in raw.items():
                    if url and ds:
                        date_index[_norm(url)] = str(ds)
            except Exception:
                pass

        # Source 2: All staging discovered.jsonl files (project-scoped + global)
        def _scan_disc(disc_path):
            if not disc_path.exists():
                return
            try:
                with open(disc_path, encoding="utf-8") as f:
                    for line in f:
                        line = line.strip()
                        if not line:
                            continue
                        item = json_mod.loads(line)
                        url = item.get("url", "")
                        ds = item.get("source_created_date")
                        if not ds and item.get("source_created_utc"):
                            try:
                                ds = _dt.fromtimestamp(
                                    item["source_created_utc"], tz=_tz.utc
                                ).isoformat()
                            except (ValueError, TypeError, OSError):
                                pass
                        if url and ds:
                            nurl = _norm(url)
                            if nurl not in date_index:
                                date_index[nurl] = str(ds)
            except Exception:
                pass

        # Project-scoped staging (data/projects/{pid}/staging/{job_id}/)
        run_obj = session.query(AnalysisRun).get(req.run_id)
        if run_obj:
            project_staging = DATA_DIR / "projects" / str(run_obj.project_id) / "staging"
            if project_staging.exists():
                project_jobs = session.query(ScrapeJob).filter_by(project_id=run_obj.project_id).all()
                for pj in project_jobs:
                    _scan_disc(project_staging / str(pj.id) / "discovered.jsonl")

        # Global staging (data/staging/*/)
        staging_base = DATA_DIR / "staging"
        if staging_base.exists():
            for subdir in staging_base.iterdir():
                if not subdir.is_dir() or subdir.name == "analysis-runs":
                    continue
                _scan_disc(subdir / "discovered.jsonl")

        # Source 3: RawPost table (match by normalized URL)
        raw_posts = session.query(RawPost.source_url, RawPost.source_created_date).filter(
            RawPost.source_created_date.isnot(None)
        ).all()
        for rp_url, rp_date in raw_posts:
            nurl = _norm(rp_url or "")
            if nurl and nurl not in date_index and rp_date:
                date_index[nurl] = str(rp_date)

        # --- Patch rows ---
        patched = 0
        for r in missing_rows:
            nurl = _norm(r.source_url or "")
            ds = date_index.get(nurl)
            if ds:
                r.source_created_date = str(ds)
                patched += 1

        if patched > 0:
            session.commit()

        still_missing = len(missing_rows) - patched

        return {
            "patched": patched,
            "already_had": already_have,
            "still_missing": still_missing,
            "total_rows": len(all_rows),
            "date_sources_found": len(date_index),
            "message": (
                f"Patched {patched} rows with dates. "
                f"{already_have} already had dates. "
                f"{still_missing} rows could not be matched."
            ),
        }
    finally:
        session.close()


@router.post("/meta-analysis/keyword-cleanup")
def meta_keyword_cleanup(req: MetaRequest):
    """Use LLM to filter out filler/irrelevant words and phrases from TF-IDF keywords.

    Steps:
    1. Query top words (top 80) and phrases (top 50) from the Keyword table
    2. Send to LLM to classify each as 'keep' or 'remove' with reason
    3. Mark removed keywords in the DB (set tfidf_score = 0)
    4. Return the classification for UI display
    """
    from ...llm.gpt_config import azure_api_5_4_mini
    from ...llm.gpt_tools import get_client, run_gpt, parse_json_string
    from ...db.models import Keyword, RawPost, Project
    from sqlalchemy import func

    session = get_session()
    try:
        # Get project context for domain-aware filtering
        project = session.query(Project).get(req.project_id)
        domain_hint = ""
        if project:
            domain_hint = f"The project analyzes social media discussions about {project.target_company or 'companies'}"
            comps = project.get_competitors() if hasattr(project, 'get_competitors') else []
            if comps:
                domain_hint += f" and competitors: {', '.join(comps)}"

        # Scope cleanup to the selected analysis run. RawPost has no project_id
        # column; the run id is the reliable boundary for generated keywords.
        post_filter = Keyword.analysis_run_id == req.run_id

        # Aggregate top words
        top_words = (
            session.query(
                Keyword.word,
                func.count().label("cnt"),
                func.sum(Keyword.tfidf_score).label("total_score"),
            )
            .filter(Keyword.is_phrase == False, Keyword.word != "", post_filter)
            .group_by(Keyword.word)
            .order_by(func.count().desc())
            .limit(80)
            .all()
        )

        # Aggregate top phrases
        top_phrases = (
            session.query(
                Keyword.phrase,
                func.count().label("cnt"),
                func.sum(Keyword.tfidf_score).label("total_score"),
            )
            .filter(Keyword.is_phrase == True, Keyword.phrase != "", post_filter)
            .group_by(Keyword.phrase)
            .order_by(func.count().desc())
            .limit(50)
            .all()
        )

        word_list = [{"term": w, "count": c, "score": round(float(s), 2)} for w, c, s in top_words]
        phrase_list = [{"term": p, "count": c, "score": round(float(s), 2)} for p, c, s in top_phrases]

        if not word_list and not phrase_list:
            return {"words": [], "phrases": [], "removed_words": 0, "removed_phrases": 0}

        word_lines = "\n".join(f"  {w['term']}: {w['count']} posts, TF-IDF={w['score']}" for w in word_list)
        phrase_lines = "\n".join(f"  {p['term']}: {p['count']} posts, TF-IDF={p['score']}" for p in phrase_list)

        prompt = (
            "You are a data quality expert cleaning up TF-IDF keyword extraction results.\n"
            f"{domain_hint}.\n\n"
            "Below are the top extracted words and phrases. Classify each as 'keep' or 'remove'.\n\n"
            "REMOVE if the term is:\n"
            "- A common filler/stop word (just, got, like, want, know, getting, looking, really, etc.)\n"
            "- A verb fragment or contraction artifact (ve, don, didn, wasn, etc.)\n"
            "- Temporal words with no analytical value (ago, today, yesterday, month, year, etc.)\n"
            "- Generic/vague terms that don't convey topic meaning (new, need, use, thing, way, etc.)\n"
            "- Very short (1-2 char) noise tokens\n\n"
            "KEEP if the term is:\n"
            "- A named entity (company, product, brand, person)\n"
            "- A domain-relevant concept (mortgage, credit card, fees, fraud, etc.)\n"
            "- An actionable topic or theme (approved, denied, complaint, switching, etc.)\n"
            "- A meaningful descriptor (expensive, reliable, terrible, etc.)\n\n"
            f"WORDS ({len(word_list)}):\n{word_lines}\n\n"
            f"PHRASES ({len(phrase_list)}):\n{phrase_lines}\n\n"
            "Return JSON:\n"
            '{"words": [{"term": "...", "action": "keep|remove", "reason": "..."}],\n'
            ' "phrases": [{"term": "...", "action": "keep|remove", "reason": "..."}]}\n'
            "Include ALL terms."
        )

        sys_prompt = _get_meta_prompt(req.project_id, "keyword_cleanup", "system")
        client = get_client(azure_api_5_4_mini)
        model = azure_api_5_4_mini["deployment"]
        raw = run_gpt(client, model, [
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": prompt},
        ], response_type="json", max_tokens=8000)

        parsed = parse_json_string(raw, client, model) if raw else {}
        word_results = parsed.get("words", []) if isinstance(parsed, dict) else []
        phrase_results = parsed.get("phrases", []) if isinstance(parsed, dict) else []

        # Build removal sets
        remove_words = {w["term"] for w in word_results if w.get("action") == "remove"}
        remove_phrases = {p["term"] for p in phrase_results if p.get("action") == "remove"}

        # Zero out TF-IDF scores for removed keywords (soft delete — keeps the rows)
        removed_w = 0
        if remove_words:
            removed_w = (
                session.query(Keyword)
                .filter(Keyword.is_phrase == False, Keyword.word.in_(remove_words), post_filter)
                .update({Keyword.tfidf_score: 0.0}, synchronize_session="fetch")
            )

        removed_p = 0
        if remove_phrases:
            removed_p = (
                session.query(Keyword)
                .filter(Keyword.is_phrase == True, Keyword.phrase.in_(remove_phrases), post_filter)
                .update({Keyword.tfidf_score: 0.0}, synchronize_session="fetch")
            )

        session.commit()

        # Save log
        out_dir = DATA_DIR / "logs" / "meta_analysis" / str(req.run_id)
        out_dir.mkdir(parents=True, exist_ok=True)
        out_file = out_dir / "keyword_cleanup.json"
        out_file.write_text(json_mod.dumps({
            "words": word_results, "phrases": phrase_results,
            "removed_word_rows": removed_w, "removed_phrase_rows": removed_p,
            "run_id": req.run_id,
        }, ensure_ascii=False, indent=2), encoding="utf-8")

        return {
            "words": word_results,
            "phrases": phrase_results,
            "removed_words": len(remove_words),
            "removed_phrases": len(remove_phrases),
            "removed_word_rows": removed_w,
            "removed_phrase_rows": removed_p,
            "saved_as": f"meta_analysis/{req.run_id}/keyword_cleanup.json",
        }
    except Exception as e:
        session.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        session.close()


# ------------------------------------------------------------------
# Sentiment Clustering  (low + high, per entity, post + comment)
# ------------------------------------------------------------------

class SentimentClusterRequest(BaseModel):
    project_id: int
    run_id: int
    max_items: int = 1000
    model: str = "gpt-5.4-mini"
    max_workers: int = 6


_MODEL_MAP = None


def _get_model_map():
    """Build model map dynamically from whatever deployments are configured.

    Each config dict is keyed by its ``deployment`` value so the tool never
    requires a specific model name — users just populate their gpt_config.py
    with whichever Azure OpenAI deployments they have access to.
    """
    global _MODEL_MAP
    if _MODEL_MAP is None:
        from ...llm import gpt_config

        _configs = [
            getattr(gpt_config, name, None)
            for name in dir(gpt_config)
            if name.startswith("azure_api") and name != "azure_word_embedding"
        ]
        _MODEL_MAP = {}
        for cfg in _configs:
            if isinstance(cfg, dict) and "deployment" in cfg:
                _MODEL_MAP[cfg["deployment"]] = cfg
    return _MODEL_MAP


@router.get("/meta-analysis/available-models")
def list_available_models():
    """Return the list of LLM deployment names available for meta-analysis."""
    return {"models": list(_get_model_map().keys())}


@router.post("/meta-analysis/sentiment-cluster")
def meta_sentiment_cluster(req: SentimentClusterRequest):
    """Cluster extreme-sentiment items per entity into up to 10 groups + Other.

    For each entity:
      1. Collect up to `max_items` items with score < -0.3 (low) and > 0.3 (high)
         separately for source_type=="thread" (post-level) and "comment" (comment-level).
      2. Stage 1 — Send to LLM to propose up to 10 groupings and assign each item.
      3. Stage 2 — For each grouping, send all its items to LLM for a 1-2 sentence reason summary.
    Entities are processed in parallel.
    """
    from ...llm.gpt_tools import get_client, run_gpt, parse_json_string, parallel_run_gpt
    from ...db.models import Project

    model_map = _get_model_map()
    api_cfg = model_map.get(req.model)
    if not api_cfg:
        raise HTTPException(400, f"Unknown model: {req.model}. Available: {list(model_map.keys())}")

    session = get_session()
    try:
        project = session.query(Project).get(req.project_id)
        if not project:
            raise HTTPException(404, "Project not found")

        # Collect entity_sentiment items for the run
        from ...db.models import ThreadAnalysisResult
        rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=req.run_id, analysis_type="entity_sentiment"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()

        # Build lookup: entity → source_type_bucket → [{score, context, source_url}]
        entity_items = {}  # entity → { "post": [...], "comment": [...] }
        for row in rows:
            try:
                result = json_mod.loads(row.result_json) if row.result_json else {}
            except Exception:
                continue
            for it in (result.get("items") or []):
                if not isinstance(it, dict):
                    continue
                ent = it.get("entity", "")
                if not ent:
                    continue
                st = it.get("source_type", "")
                bucket = "post" if st == "thread" else "comment" if st == "comment" else None
                if bucket is None:
                    continue
                score = it.get("score")
                if score is None:
                    continue
                ctx = it.get("context", "")
                if not ctx:
                    continue
                entity_items.setdefault(ent, {"post": [], "comment": []})
                entity_items[ent][bucket].append({
                    "score": score,
                    "context": ctx[:300],
                    "source_url": row.source_url,
                })

        if not entity_items:
            return {"entities": {}, "message": "No entity sentiment items found"}

        client = get_client(api_cfg)
        model_name = api_cfg["deployment"]

        # Load customisable prompts
        s1_sys = _get_meta_prompt(req.project_id, "sentiment_cluster", "stage1_system")
        s2_sys = _get_meta_prompt(req.project_id, "sentiment_cluster", "stage2_system")

        # Process all entity/level/polarity combos in parallel
        import concurrent.futures

        all_results = {}  # entity → { post_low, post_high, comment_low, comment_high }

        def _cluster_one(entity, level, polarity, items):
            """Stage 1 + Stage 2 for one entity/level/polarity."""
            if polarity == "low":
                filtered = sorted([i for i in items if i["score"] < -0.3], key=lambda x: x["score"])
            else:
                filtered = sorted([i for i in items if i["score"] > 0.3], key=lambda x: -x["score"])
            filtered = filtered[:req.max_items]
            if len(filtered) < 3:
                return {"groups": [], "item_count": len(filtered), "skipped": True}

            # Stage 1: discover themes using a representative sample
            # Sending all items overwhelms the LLM and truncates JSON output.
            # Use up to 150 items for theme discovery, then assign all items.
            STAGE1_SAMPLE = 150
            sample = filtered[:STAGE1_SAMPLE]
            polarity_label = "negative (score < -0.3)" if polarity == "low" else "positive (score > 0.3)"
            item_lines = "\n".join(
                f"  [{i+1}] score={it['score']:.2f} | {it['context']}"
                for i, it in enumerate(sample)
            )
            stage1_prompt = (
                f"You are analysing social media sentiment about '{entity}'.\n"
                f"Below are {len(sample)} {polarity_label} sentiment excerpts (sampled from {len(filtered)} total) at the {level} level.\n\n"
                f"ITEMS:\n{item_lines}\n\n"
                "Create up to 10 thematic groupings that categorise these items by their reason for "
                f"{'poor' if polarity == 'low' else 'positive'} sentiment. "
                "Also include an 'Other' group for items that don't fit.\n\n"
                "Assign EVERY item (by its number) to exactly one group.\n\n"
                "Return JSON:\n"
                '{"groups": [\n'
                '  {"name": "Short Title Here", "item_ids": [1, 3, 7, ...]},\n'
                '  ...\n'
                ']}\n'
                "Group names should be short noun-phrase titles (2-5 words) like 'Unexpected Interest Charges' or 'Fraud Claim Denials'. "
                "Every item number must appear exactly once."
            )

            raw1 = run_gpt(client, model_name, [
                {"role": "system", "content": s1_sys},
                {"role": "user", "content": stage1_prompt},
            ], response_type="json", max_tokens=100000)
            parsed1 = parse_json_string(raw1, client, model_name) if raw1 else {}
            groups = []
            if isinstance(parsed1, dict):
                groups = (
                    parsed1.get("groups")
                    or parsed1.get("clusters")
                    or parsed1.get("themes")
                    or []
                )
            elif isinstance(parsed1, list):
                groups = parsed1
            if not groups:
                groups = [{
                    "name": "Negative Sentiment" if polarity == "low" else "Positive Sentiment",
                    "item_ids": list(range(1, len(filtered) + 1)),
                }]

            # If we sampled, assign remaining items to groups via a fast classification pass
            if len(filtered) > len(sample):
                remaining = filtered[STAGE1_SAMPLE:]
                group_names = [g["name"] for g in groups]
                ASSIGN_BATCH = 200
                for bi in range(0, len(remaining), ASSIGN_BATCH):
                    batch = remaining[bi:bi + ASSIGN_BATCH]
                    batch_lines = "\n".join(
                        f"  [{bi + STAGE1_SAMPLE + j + 1}] score={it['score']:.2f} | {it['context']}"
                        for j, it in enumerate(batch)
                    )
                    assign_prompt = (
                        f"Assign each item below to exactly one of these groups: {', '.join(group_names)}\n\n"
                        f"ITEMS:\n{batch_lines}\n\n"
                        'Return JSON: {{"assignments": [{{"id": 1, "group": "Group Name"}}, ...]}}\n'
                        "Use ONLY group names from the list above."
                    )
                    raw_assign = run_gpt(client, model_name, [
                        {"role": "system", "content": "You classify sentiment excerpts into predefined groups."},
                        {"role": "user", "content": assign_prompt},
                    ], response_type="json", max_tokens=100000)
                    parsed_assign = parse_json_string(raw_assign, client, model_name) if raw_assign else {}
                    assignments = parsed_assign.get("assignments", []) if isinstance(parsed_assign, dict) else []
                    # Merge assignments into groups
                    name_to_group = {g["name"]: g for g in groups}
                    for a in assignments:
                        gname = a.get("group", "")
                        aid = a.get("id")
                        if gname in name_to_group and aid is not None:
                            name_to_group[gname].setdefault("item_ids", []).append(aid)

            # Stage 2: summarize each group
            stage2_messages = []
            for g in groups:
                ids = g.get("item_ids", [])
                group_items = [filtered[i-1] for i in ids if 1 <= i <= len(filtered)]
                if not group_items:
                    stage2_messages.append(None)
                    continue
                excerpts = "\n".join(f"  - score={it['score']:.2f}: {it['context']}" for it in group_items[:50])
                stage2_messages.append([
                    {"role": "system", "content": s2_sys},
                    {"role": "user", "content": (
                        f"Entity: {entity}\n"
                        f"Group: {g['name']}\n"
                        f"Polarity: {polarity_label}\n"
                        f"Excerpts ({len(group_items)}):\n{excerpts}\n\n"
                        "Write exactly ONE sentence summarising what drives this sentiment. "
                        "Be direct and specific — describe what users are experiencing or feeling, not the cluster itself. "
                        "Example style: 'Users report high and unexpected interest charges, with promised low-rate offers turning into steep APRs and ongoing finance charges.'"
                    )},
                ])

            summaries = parallel_run_gpt(
                client, model_name, stage2_messages,
                response_type="text", max_tokens=256,
                max_workers=min(req.max_workers, len(stage2_messages)),
            )

            out_groups = []
            for i, g in enumerate(groups):
                ids = g.get("item_ids", [])
                group_items = [filtered[j-1] for j in ids if 1 <= j <= len(filtered)]
                summary_text = summaries[i] if i < len(summaries) and summaries[i] else ""
                if isinstance(summary_text, dict) and "error" in summary_text:
                    summary_text = ""
                out_groups.append({
                    "name": g["name"],
                    "count": len(group_items),
                    "summary": summary_text,
                    "avg_score": round(sum(it["score"] for it in group_items) / len(group_items), 3) if group_items else 0,
                    "sample_contexts": [it["context"] for it in group_items[:5]],
                    "source_urls": list(set(it["source_url"] for it in group_items))[:10],
                })
            return {"groups": out_groups, "item_count": len(filtered), "skipped": False}

        # Build work items for all entity × level × polarity combos
        work = []
        for entity, levels in entity_items.items():
            for level in ["post", "comment"]:
                for polarity in ["low", "high"]:
                    work.append((entity, level, polarity, levels.get(level, [])))

        # Run in parallel across entities (each entity/level/polarity is independent)
        with concurrent.futures.ThreadPoolExecutor(max_workers=req.max_workers) as executor:
            futures = {
                executor.submit(_cluster_one, ent, lvl, pol, items): (ent, lvl, pol)
                for ent, lvl, pol, items in work
            }
            for future in concurrent.futures.as_completed(futures):
                ent, lvl, pol = futures[future]
                try:
                    res = future.result()
                except Exception as e:
                    res = {"groups": [], "error": str(e)}
                all_results.setdefault(ent, {})[f"{lvl}_{pol}"] = res

        # Save to disk
        out_dir = DATA_DIR / "logs" / "meta_analysis" / str(req.run_id)
        out_dir.mkdir(parents=True, exist_ok=True)
        out_file = out_dir / "sentiment_clusters.json"
        out_file.write_text(json_mod.dumps(all_results, ensure_ascii=False, indent=2), encoding="utf-8")

        return {
            "entities": all_results,
            "saved_as": f"meta_analysis/{req.run_id}/sentiment_clusters.json",
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        session.close()


@router.get("/meta-analysis/sentiment-clusters")
def get_sentiment_clusters(run_id: int = Query(...)):
    """Retrieve previously computed sentiment clusters for a run."""
    out_file = DATA_DIR / "logs" / "meta_analysis" / str(run_id) / "sentiment_clusters.json"
    if not out_file.exists():
        return {"entities": {}}
    try:
        return {"entities": json_mod.loads(out_file.read_text(encoding="utf-8"))}
    except Exception:
        return {"entities": {}}


# ------------------------------------------------------------------
#  Co-Mention Pair Sentiment Comparison
# ------------------------------------------------------------------
#  Tag-Based Sentiment Clustering (Method 2)
# ------------------------------------------------------------------

class TagClusterRequest(BaseModel):
    project_id: int
    run_id: int
    source_level: str = "all"  # "all", "post", "comment"
    model: str = "gpt-5.4-mini"
    max_workers: int = 6


@router.post("/meta-analysis/sentiment-cluster-tags")
def meta_sentiment_cluster_tags(req: TagClusterRequest):
    """Cluster entity sentiment by tags. Optionally consolidate similar tags via LLM first.

    For each entity: group items by their tags, compute avg sentiment per tag.
    Use LLM to consolidate near-duplicate tags into canonical groups.
    """
    from ...llm.gpt_tools import get_client, run_gpt, parse_json_string
    from ...db.models import ThreadAnalysisResult, Project
    from collections import defaultdict

    model_map = _get_model_map()
    api_cfg = model_map.get(req.model)
    if not api_cfg:
        raise HTTPException(400, f"Unknown model: {req.model}. Available: {list(model_map.keys())}")

    session = get_session()
    try:
        project = session.query(Project).get(req.project_id)
        if not project:
            raise HTTPException(404, "Project not found")

        rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=req.run_id, analysis_type="entity_sentiment"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()

        # Build per-entity tag data: entity → tag → [{score, context, source_url, source_type}]
        level_filter = "thread" if req.source_level == "post" else req.source_level
        entity_tag_data = {}  # entity → tag → [items]
        for row in rows:
            try:
                result = json_mod.loads(row.result_json) if row.result_json else {}
            except Exception:
                continue
            for it in (result.get("items") or []):
                if not isinstance(it, dict):
                    continue
                ent = it.get("entity", "")
                if not ent:
                    continue
                st = it.get("source_type", "")
                if req.source_level != "all" and st != level_filter:
                    continue
                tags = it.get("tags") or []
                if not isinstance(tags, list):
                    tags = [str(tags)]
                score = it.get("score")
                if score is None:
                    continue
                ctx = (it.get("context") or "")[:300]
                st = it.get("source_type", "")
                for tag in tags:
                    if not tag or not isinstance(tag, str):
                        continue
                    entity_tag_data.setdefault(ent, {}).setdefault(tag, []).append({
                        "score": score,
                        "context": ctx,
                        "source_url": row.source_url or "",
                        "source_type": st,
                    })

        if not entity_tag_data:
            return {"entities": {}, "message": "No entity sentiment items with tags found"}

        client = get_client(api_cfg)
        model_name = api_cfg["deployment"]

        import concurrent.futures

        def _process_entity(entity, tag_map):
            """Consolidate tags via LLM then compute per-tag stats."""
            # Step 1: Ask LLM to consolidate near-duplicate tags
            tag_names = sorted(tag_map.keys())
            tag_counts = {t: len(items) for t, items in tag_map.items()}
            consolidation_prompt = (
                f"Below is a list of sentiment tags used to describe experiences with '{entity}', "
                f"with their occurrence counts:\n\n"
                + "\n".join(f"  - {t} ({tag_counts[t]})" for t in tag_names)
                + "\n\nSome tags may be near-duplicates or overlapping. "
                "Consolidate them into canonical groups for analysis. "
                "Map EVERY tag to a canonical name. Tags that are unique stay as-is.\n\n"
                "Return JSON:\n"
                '{"mappings": {"original_tag": "canonical_tag", ...}}\n\n'
                "Keep canonical names short (2-4 words). Preserve meaningful distinctions."
            )

            raw = run_gpt(client, model_name, [
                {"role": "system", "content": "You are an expert at organising and consolidating tag taxonomies."},
                {"role": "user", "content": consolidation_prompt},
            ], response_type="json", max_tokens=8000)
            mappings = {}
            try:
                parsed = parse_json_string(raw, client, model_name) if raw else {}
                mappings = parsed.get("mappings", {}) if isinstance(parsed, dict) else {}
            except Exception:
                pass

            # Apply consolidation
            consolidated = {}  # canonical_tag → [items]
            for tag, items in tag_map.items():
                canonical = mappings.get(tag, tag)
                consolidated.setdefault(canonical, []).extend(items)

            # Step 2: Compute per-tag stats
            groups = []
            for tag, items in sorted(consolidated.items(), key=lambda x: -len(x[1])):
                scores = [it["score"] for it in items]
                avg_score = round(sum(scores) / len(scores), 3) if scores else 0
                # Split into post/comment counts
                post_count = sum(1 for it in items if it["source_type"] in ("thread", "poster"))
                comment_count = sum(1 for it in items if it["source_type"] == "comment")
                urls = list(set(it["source_url"] for it in items if it["source_url"]))
                groups.append({
                    "name": tag,
                    "count": len(items),
                    "post_count": post_count,
                    "comment_count": comment_count,
                    "avg_score": avg_score,
                    "min_score": round(min(scores), 2) if scores else 0,
                    "max_score": round(max(scores), 2) if scores else 0,
                    "sample_contexts": [it["context"] for it in sorted(items, key=lambda x: abs(x["score"]), reverse=True)[:5]],
                    "source_urls": urls[:15],
                })
            return groups

        all_results = {}
        entities = list(entity_tag_data.keys())
        with concurrent.futures.ThreadPoolExecutor(max_workers=min(req.max_workers, len(entities))) as executor:
            futures = {
                executor.submit(_process_entity, ent, entity_tag_data[ent]): ent
                for ent in entities
            }
            for future in concurrent.futures.as_completed(futures):
                ent = futures[future]
                try:
                    all_results[ent] = {"groups": future.result()}
                except Exception as e:
                    all_results[ent] = {"groups": [], "error": str(e)}

        # Save to disk
        out_dir = DATA_DIR / "logs" / "meta_analysis" / str(req.run_id)
        out_dir.mkdir(parents=True, exist_ok=True)
        level_suffix = f"_{req.source_level}" if req.source_level != "all" else ""
        out_file = out_dir / f"sentiment_clusters_tags{level_suffix}.json"
        out_file.write_text(json_mod.dumps(all_results, ensure_ascii=False, indent=2), encoding="utf-8")

        return {"entities": all_results, "saved_as": f"meta_analysis/{req.run_id}/sentiment_clusters_tags{level_suffix}.json"}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        session.close()


@router.get("/meta-analysis/sentiment-clusters-tags")
def get_sentiment_clusters_tags(run_id: int = Query(...), source_level: str = Query("all")):
    """Retrieve previously computed tag-based sentiment clusters for a run."""
    level_suffix = f"_{source_level}" if source_level != "all" else ""
    out_file = DATA_DIR / "logs" / "meta_analysis" / str(run_id) / f"sentiment_clusters_tags{level_suffix}.json"
    if not out_file.exists():
        return {"entities": {}}
    try:
        return {"entities": json_mod.loads(out_file.read_text(encoding="utf-8"))}
    except Exception:
        return {"entities": {}}


# ------------------------------------------------------------------
#  Discovery Sentiment Clustering (Method 3) — map-refine approach
# ------------------------------------------------------------------

class DiscoveryClusterRequest(BaseModel):
    project_id: int
    run_id: int
    source_level: str = "all"  # "all", "post", "comment"
    sample_size: int = 300  # total items to sample per entity
    batch_size: int = 50    # items per sequential LLM call
    model: str = "gpt-5.4-mini"
    max_workers: int = 6


@router.post("/meta-analysis/sentiment-cluster-discovery")
def meta_sentiment_cluster_discovery(req: DiscoveryClusterRequest):
    """Discover sentiment clusters via sequential map-refine over sampled threads.

    For each entity:
      1. Filter items with high absolute entity-sentiment (|score| > 0.3).
      2. Randomly sample up to `sample_size` items.
      3. Pass `batch_size` items at a time to the LLM, which maintains and refines
         a running set of sentiment clusters with up to 3 representative quotes each.
    Entities are processed in parallel.
    """
    from ...llm.gpt_tools import get_client, run_gpt, parse_json_string
    from ...db.models import ThreadAnalysisResult, Project
    import random

    model_map = _get_model_map()
    api_cfg = model_map.get(req.model)
    if not api_cfg:
        raise HTTPException(400, f"Unknown model: {req.model}. Available: {list(model_map.keys())}")

    session = get_session()
    try:
        project = session.query(Project).get(req.project_id)
        if not project:
            raise HTTPException(404, "Project not found")

        rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=req.run_id, analysis_type="entity_sentiment"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()

        # Build per-entity items with high absolute sentiment
        level_filter = "thread" if req.source_level == "post" else req.source_level
        entity_items = {}  # entity → [{score, context, source_url, source_type}]
        for row in rows:
            try:
                result = json_mod.loads(row.result_json) if row.result_json else {}
            except Exception:
                continue
            for it in (result.get("items") or []):
                if not isinstance(it, dict):
                    continue
                ent = it.get("entity", "")
                if not ent:
                    continue
                st = it.get("source_type", "")
                if req.source_level != "all" and st != level_filter:
                    continue
                score = it.get("score")
                if score is None or abs(score) <= 0.3:
                    continue
                ctx = (it.get("context") or "")[:300]
                if not ctx:
                    continue
                entity_items.setdefault(ent, []).append({
                    "score": score,
                    "context": ctx,
                    "source_url": row.source_url or "",
                    "source_type": it.get("source_type", ""),
                })

        if not entity_items:
            return {"entities": {}, "message": "No high-sentiment entity items found"}

        client = get_client(api_cfg)
        model_name = api_cfg["deployment"]

        import concurrent.futures

        def _discover_entity(entity, items):
            """Sequential map-refine: pass batches to LLM to build running clusters."""
            # Sample and shuffle
            sampled = items if len(items) <= req.sample_size else random.sample(items, req.sample_size)
            random.shuffle(sampled)

            if len(sampled) < 3:
                return {"groups": [], "item_count": len(sampled), "skipped": True}

            clusters_json = "[]"  # running state, starts empty

            for batch_start in range(0, len(sampled), req.batch_size):
                batch = sampled[batch_start:batch_start + req.batch_size]
                batch_num = batch_start // req.batch_size + 1
                total_batches = (len(sampled) + req.batch_size - 1) // req.batch_size

                item_lines = "\n".join(
                    f"  [{i+1}] score={it['score']:.2f} | {it['context']}"
                    + (f" | url={it['source_url']}" if it['source_url'] else "")
                    for i, it in enumerate(batch)
                )

                prompt = (
                    f"You are building a running summary of key sentiment clusters about '{entity}'.\n\n"
                    f"CURRENT CLUSTERS (from previous batches):\n```\n{clusters_json}\n```\n\n"
                    f"NEW ITEMS (batch {batch_num}/{total_batches}, {len(batch)} items):\n{item_lines}\n\n"
                    "TASK: Update the clusters based on these new items. You may:\n"
                    "  - ADD new clusters if you see new themes\n"
                    "  - MERGE clusters that turn out to be the same thing\n"
                    "  - UPDATE counts and quotes for existing clusters\n"
                    "  - REMOVE clusters that turned out to be noise (< 2 items)\n\n"
                    "Maintain up to 15 clusters. Each cluster should have:\n"
                    "  - name: short descriptive title (2-5 words)\n"
                    "  - polarity: 'positive', 'negative', or 'mixed'\n"
                    "  - count: approximate number of items seen so far\n"
                    "  - avg_score: approximate average sentiment score\n"
                    "  - quotes: up to 3 representative quotes (exact text from items, with source URL if available)\n"
                    "  - summary: one sentence describing this cluster\n\n"
                    "Return JSON:\n"
                    '{"clusters": [\n'
                    '  {"name": "...", "polarity": "...", "count": N, "avg_score": -0.7, '
                    '"quotes": [{"text": "...", "url": "..."}, ...], "summary": "..."},\n'
                    '  ...\n'
                    "]}"
                )

                raw = run_gpt(client, model_name, [
                    {"role": "system", "content": (
                        "You are an expert at iteratively building sentiment cluster summaries. "
                        "Each call gives you new evidence to refine your clusters. "
                        "Be precise with counts and preserve the best representative quotes."
                    )},
                    {"role": "user", "content": prompt},
                ], response_type="json", max_tokens=8000)

                try:
                    parsed = parse_json_string(raw, client, model_name) if raw else {}
                    new_clusters = parsed.get("clusters", []) if isinstance(parsed, dict) else []
                    if new_clusters:
                        clusters_json = json_mod.dumps(new_clusters, ensure_ascii=False)
                except Exception:
                    pass  # Keep previous clusters_json on failure

            # Parse final result
            try:
                final_clusters = json_mod.loads(clusters_json) if isinstance(clusters_json, str) else clusters_json
            except Exception:
                final_clusters = []

            groups = []
            for c in (final_clusters if isinstance(final_clusters, list) else []):
                if not isinstance(c, dict):
                    continue
                quotes = c.get("quotes", [])
                if isinstance(quotes, list):
                    quotes = [q if isinstance(q, dict) else {"text": str(q), "url": ""} for q in quotes[:3]]
                else:
                    quotes = []
                groups.append({
                    "name": c.get("name", "Unknown"),
                    "polarity": c.get("polarity", "mixed"),
                    "count": c.get("count", 0),
                    "avg_score": round(c.get("avg_score", 0), 3) if c.get("avg_score") is not None else 0,
                    "summary": c.get("summary", ""),
                    "quotes": quotes,
                })
            # Sort: negative first, then positive
            groups.sort(key=lambda g: g.get("avg_score", 0))
            return {"groups": groups, "item_count": len(sampled), "skipped": False}

        all_results = {}
        entities = list(entity_items.keys())
        with concurrent.futures.ThreadPoolExecutor(max_workers=min(req.max_workers, len(entities))) as executor:
            futures = {
                executor.submit(_discover_entity, ent, entity_items[ent]): ent
                for ent in entities
            }
            for future in concurrent.futures.as_completed(futures):
                ent = futures[future]
                try:
                    all_results[ent] = future.result()
                except Exception as e:
                    all_results[ent] = {"groups": [], "error": str(e)}

        # Save to disk
        out_dir = DATA_DIR / "logs" / "meta_analysis" / str(req.run_id)
        out_dir.mkdir(parents=True, exist_ok=True)
        level_suffix = f"_{req.source_level}" if req.source_level != "all" else ""
        out_file = out_dir / f"sentiment_clusters_discovery{level_suffix}.json"
        out_file.write_text(json_mod.dumps(all_results, ensure_ascii=False, indent=2), encoding="utf-8")

        return {"entities": all_results, "saved_as": f"meta_analysis/{req.run_id}/sentiment_clusters_discovery{level_suffix}.json"}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        session.close()


@router.get("/meta-analysis/sentiment-clusters-discovery")
def get_sentiment_clusters_discovery(run_id: int = Query(...), source_level: str = Query("all")):
    """Retrieve previously computed discovery-based sentiment clusters for a run."""
    level_suffix = f"_{source_level}" if source_level != "all" else ""
    out_file = DATA_DIR / "logs" / "meta_analysis" / str(run_id) / f"sentiment_clusters_discovery{level_suffix}.json"
    if not out_file.exists():
        return {"entities": {}}
    try:
        return {"entities": json_mod.loads(out_file.read_text(encoding="utf-8"))}
    except Exception:
        return {"entities": {}}


# ------------------------------------------------------------------
#  Co-Mention Pair Sentiment Comparison
# ------------------------------------------------------------------

class CoMentionPairRequest(BaseModel):
    project_id: int
    run_id: int
    source_level: str = "all"  # "all", "post", "comment"
    max_contexts: int = 400
    min_comentions: int = 1
    target_only: bool = False
    target_entity: str = ""  # Override target entity (uses consolidated name if available)
    model: str = "gpt-5.4-mini"
    max_workers: int = 6


@router.post("/meta-analysis/comention-pairs")
def meta_comention_pairs(req: CoMentionPairRequest):
    """For every entity pair with >=1 co-mentions, produce an LLM comparison summary.

    Steps per pair:
      1. Collect co-mention contexts (both entity contexts + scores per thread).
      2. If more than max_contexts, randomly sample down to max_contexts.
      3. Send to LLM asking for a short comparative analysis of how the two entities
         are discussed when they appear together.
    All pairs are processed in parallel.
    """
    from ...llm.gpt_tools import get_client, run_gpt, parse_json_string, parallel_run_gpt
    from ...db.models import ThreadAnalysisResult, Project
    from collections import defaultdict

    model_map = _get_model_map()
    api_cfg = model_map.get(req.model)
    if not api_cfg:
        raise HTTPException(400, f"Unknown model: {req.model}. Available: {list(model_map.keys())}")

    session = get_session()
    try:
        project = session.query(Project).get(req.project_id)
        if not project:
            raise HTTPException(404, "Project not found")

        rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=req.run_id, analysis_type="entity_sentiment"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()

        # Build per-thread entity items: source_url → entity → [{score, context, source_type}]
        level_filter = "thread" if req.source_level == "post" else req.source_level
        thread_entities = defaultdict(lambda: defaultdict(list))
        for row in rows:
            try:
                result = json_mod.loads(row.result_json) if row.result_json else {}
            except Exception:
                continue
            for it in (result.get("items") or []):
                if not isinstance(it, dict):
                    continue
                ent = it.get("entity", "")
                if not ent:
                    continue
                st = it.get("source_type", "")
                if req.source_level != "all" and st != level_filter:
                    continue
                thread_entities[row.source_url][ent].append({
                    "score": it.get("score", 0),
                    "context": (it.get("context", ""))[:250],
                    "source_type": st,
                })

        # Find all entity pairs with co-mentions
        pair_data = defaultdict(list)  # (a, b) → [{source_url, a_ctx, a_score, b_ctx, b_score}]
        for url, ent_map in thread_entities.items():
            entities = sorted(ent_map.keys())
            for i in range(len(entities)):
                for j in range(i + 1, len(entities)):
                    a, b = entities[i], entities[j]
                    a_items = ent_map[a]
                    b_items = ent_map[b]
                    best_a = max(a_items, key=lambda x: abs(x["score"])) if a_items else None
                    best_b = max(b_items, key=lambda x: abs(x["score"])) if b_items else None
                    if best_a and best_b:
                        pair_data[(a, b)].append({
                            "source_url": url,
                            "a_score": best_a["score"],
                            "a_context": best_a["context"],
                            "b_score": best_b["score"],
                            "b_context": best_b["context"],
                        })

        # Filter pairs by min co-mention count
        pairs = {k: v for k, v in pair_data.items() if len(v) >= req.min_comentions}

        # If target_only, keep only pairs where at least one entity is the target
        if req.target_only:
            target = req.target_entity.strip() or (project.target_company or "" if project else "")
            if target:
                pairs = {k: v for k, v in pairs.items() if target in k}

        if not pairs:
            return {"pairs": [], "message": "No entity pairs with co-mentions found"}

        import random

        client = get_client(api_cfg)
        model_name = api_cfg["deployment"]
        comention_sys = _get_meta_prompt(req.project_id, "comention_pairs", "system")

        # Build LLM messages for all pairs
        pair_keys = list(pairs.keys())
        messages_list = []
        for a, b in pair_keys:
            co_items = pairs[(a, b)]
            # Sample if over max_contexts
            if len(co_items) > req.max_contexts:
                co_items = random.sample(co_items, req.max_contexts)
            item_lines = "\n".join(
                f"  Thread {i+1}: {a} score={it['a_score']:.2f} \"{it['a_context']}\"  |  "
                f"{b} score={it['b_score']:.2f} \"{it['b_context']}\""
                for i, it in enumerate(co_items)
            )
            messages_list.append([
                {"role": "system", "content": comention_sys},
                {"role": "user", "content": (
                    f"Below are {len(co_items)} social media threads/comments where both "
                    f"'{a}' and '{b}' are mentioned together, with sentiment scores "
                    f"(-1=very negative to +1=very positive) and context excerpts.\n\n"
                    f"CO-MENTIONS:\n{item_lines}\n\n"
                    "Provide a comparison in JSON format:\n"
                    "{\n"
                    f'  "entity_a": "{a}",\n'
                    f'  "entity_b": "{b}",\n'
                    '  "a_avg_sentiment": <float>,\n'
                    '  "b_avg_sentiment": <float>,\n'
                    '  "comparison": "<2-3 sentence comparison of how these entities are discussed when mentioned together>",\n'
                    '  "key_themes": ["<theme 1>", "<theme 2>", ...],\n'
                    '  "sentiment_winner": "<entity name with more positive sentiment, or \'tie\'>"\n'
                    "}"
                )},
            ])

        logger.info(f"Co-mention pairs: {len(pairs)} qualifying pairs (≥2 co-mentions), "
                     f"{len(messages_list)} LLM calls queued")

        # Run all pairs in parallel
        raw_results = parallel_run_gpt(
            client, model_name, messages_list,
            response_type="json", max_tokens=1024,
            max_workers=min(req.max_workers, len(messages_list)),
        )

        output_pairs = []
        for i, (a, b) in enumerate(pair_keys):
            raw = raw_results[i] if i < len(raw_results) else None
            parsed = {}
            if isinstance(raw, dict):
                # parallel_run_gpt may return a dict directly (already parsed JSON) or error dict
                if "error" not in raw:
                    parsed = raw
            elif isinstance(raw, str) and raw.strip():
                parsed = parse_json_string(raw, client, model_name) or {}
                if not isinstance(parsed, dict):
                    parsed = {}
            co_items = pairs[(a, b)]
            a_scores = [it["a_score"] for it in co_items]
            b_scores = [it["b_score"] for it in co_items]
            output_pairs.append({
                "entity_a": a,
                "entity_b": b,
                "co_mention_count": len(co_items),
                "a_avg_score": round(sum(a_scores) / len(a_scores), 3) if a_scores else 0,
                "b_avg_score": round(sum(b_scores) / len(b_scores), 3) if b_scores else 0,
                "comparison": parsed.get("comparison", ""),
                "key_themes": parsed.get("key_themes", []),
                "sentiment_winner": parsed.get("sentiment_winner", ""),
            })

        successful = sum(1 for p in output_pairs if p["comparison"])
        logger.info(f"Co-mention pairs: {successful}/{len(output_pairs)} pairs got LLM comparisons")

        # Sort by co-mention count descending
        output_pairs.sort(key=lambda x: -x["co_mention_count"])

        # Save to disk
        out_dir = DATA_DIR / "logs" / "meta_analysis" / str(req.run_id)
        out_dir.mkdir(parents=True, exist_ok=True)
        level_suffix = f"_{req.source_level}" if req.source_level != "all" else ""
        out_file = out_dir / f"comention_pairs{level_suffix}.json"
        out_file.write_text(json_mod.dumps(output_pairs, ensure_ascii=False, indent=2), encoding="utf-8")

        return {
            "pairs": output_pairs,
            "total_pairs": len(output_pairs),
            "saved_as": f"meta_analysis/{req.run_id}/comention_pairs{level_suffix}.json",
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        session.close()


@router.get("/meta-analysis/comention-pairs")
def get_comention_pairs(run_id: int = Query(...), source_level: str = Query("all")):
    """Retrieve previously computed co-mention pair comparisons."""
    level_suffix = f"_{source_level}" if source_level != "all" else ""
    base_dir = DATA_DIR / "logs" / "meta_analysis" / str(run_id)
    out_file = base_dir / f"comention_pairs{level_suffix}.json"
    # Fall back to the "all" file if level-specific file doesn't exist
    if not out_file.exists() and source_level != "all":
        out_file = base_dir / "comention_pairs.json"
    if not out_file.exists():
        return {"pairs": []}
    try:
        return {"pairs": json_mod.loads(out_file.read_text(encoding="utf-8"))}
    except Exception:
        return {"pairs": []}


# ------------------------------------------------------------------
#  Thread Content Index (pre-warm staging cache)
# ------------------------------------------------------------------

class BuildThreadIndexRequest(BaseModel):
    project_id: int


@router.post("/meta-analysis/build-thread-index")
def build_thread_index(req: BuildThreadIndexRequest):
    """Build a persistent URL→(file,offset) index for a project's staging data.

    The index is saved to disk and auto-loaded on subsequent requests,
    so it survives server restarts without re-scanning all JSONL files.
    """
    import time
    from .analysis import (
        _build_and_persist_offset_index,
        _thread_content_cache, _thread_content_cache_files, _thread_offset_index,
    )

    session = get_session()
    try:
        # Clear existing caches so we force a full rebuild
        _thread_content_cache.pop(req.project_id, None)
        _thread_content_cache_files.pop(req.project_id, None)
        _thread_offset_index.pop(req.project_id, None)

        t0 = time.time()
        offsets, files, total = _build_and_persist_offset_index(req.project_id, session)
        elapsed = round(time.time() - t0, 2)

        return {
            "project_id": req.project_id,
            "threads_indexed": total,
            "files_scanned": len(files),
            "elapsed_seconds": elapsed,
        }
    finally:
        session.close()


@router.get("/meta-analysis/thread-index-status")
def thread_index_status(project_id: int = Query(...)):
    """Return current state of the thread index for a project."""
    from .analysis import _thread_content_cache, _thread_offset_index, _get_index_path

    cache = _thread_content_cache.get(project_id)
    offsets = _thread_offset_index.get(project_id)

    # Check persisted index file on disk
    last_built = None
    disk_count = 0
    idx_path = _get_index_path(project_id)
    if idx_path.exists():
        try:
            disk_status = json_mod.loads(idx_path.read_text(encoding="utf-8"))
            last_built = disk_status.get("built_at")
            disk_count = disk_status.get("threads", 0)
        except Exception:
            pass

    in_memory = cache is not None and bool(cache)
    has_persisted = last_built is not None

    return {
        "project_id": project_id,
        "indexed": in_memory or has_persisted,
        "in_memory": in_memory,
        "persisted": has_persisted,
        "threads_indexed": len(cache) if cache else (len(offsets) if offsets else disk_count),
        "last_built": last_built,
    }


# ------------------------------------------------------------------
#  Meta-Analysis Status (last-run timestamps)
# ------------------------------------------------------------------

@router.get("/meta-analysis/status")
def meta_analysis_status(run_id: int = Query(...)):
    """Return last-run timestamps for each meta-analysis type."""
    out_dir = DATA_DIR / "logs" / "meta_analysis" / str(run_id)
    file_map = {
        "summarize": "summary_v2.json",
        "comparison": "comparison_context_v2.json",
        "tag_consolidation": "tag_apply_log.json",
        "keyword_cleanup": "keyword_cleanup.json",
        "sentiment_clusters": "sentiment_clusters.json",
        "comention_pairs": "comention_pairs.json",
        "dimension_cells": "dimension_cells.json",
        "dimension_cell_tags": "dimension_cell_tags.json",
        "dimension_consolidation": "dimension_apply_log.json",
    }
    result = {}
    for key, filename in file_map.items():
        f = out_dir / filename
        if f.exists():
            try:
                mtime = f.stat().st_mtime
                result[key] = datetime.fromtimestamp(mtime, tz=timezone.utc).isoformat()
            except Exception:
                result[key] = None
        else:
            result[key] = None
    return result


# ------------------------------------------------------------------
#  Dimension Cell Meta-Analysis (batch)
# ------------------------------------------------------------------

class DimensionCellMetaRequest(BaseModel):
    project_id: int
    run_id: int
    model: str = "gpt-5.4-mini"
    max_workers: int = 6
    target_only: bool = False
    target_entity: str = ""  # Override target entity (uses consolidated name if available)


def _iter_dim_entries(dim: dict):
    """Yield (entity, score, evidence) from a dimension entry (both schemas)."""
    ent = dim.get("entity")
    if ent:
        sc = dim.get("entity_score")
        if sc is None:
            sc = (dim.get("entity_scores") or {}).get(ent)
        if sc is not None:
            yield (ent, float(sc), dim.get("evidence", ""))
        return
    es = dim.get("entity_scores") or {}
    evidence = dim.get("evidence", "")
    for ent_name, sc in es.items():
        if sc is not None:
            yield (ent_name, float(sc), evidence)


@router.post("/meta-analysis/dimension-cells")
def meta_dimension_cells(req: DimensionCellMetaRequest):
    """Pre-generate crisp AI summaries for every dimension × entity cell.

    For each cell, collects evidence excerpts and produces a 2-3 bullet-point
    summary calling out key positive/negative drivers with post references.
    Results are saved to disk for instant retrieval.
    """
    from ...llm.gpt_tools import get_client, parallel_run_gpt, parse_json_string
    from ...db.models import ThreadAnalysisResult, Project

    model_map = _get_model_map()
    api_cfg = model_map.get(req.model, model_map.get("gpt-5.4-mini"))
    client = get_client(api_cfg)
    model_name = api_cfg["deployment"]

    session = get_session()
    try:
        # Resolve configured entities
        project = session.query(Project).get(req.project_id)
        from ...api.routes.analysis import _build_entity_list_from_project, _discover_entities_from_data
        configured = _build_entity_list_from_project(project)
        if not configured:
            configured = _discover_entities_from_data(session, req.run_id)
        configured_set = set(configured) if configured else None

        # Resolve effective target entity: explicit override > project config
        target = req.target_entity.strip() or (project.target_company or "" if project else "")

        # If target_only, restrict to just the target entity
        if req.target_only and target:
            configured_set = {target}

        # Load dimension rows
        rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=req.run_id, analysis_type="dimension",
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == ""),
            ThreadAnalysisResult.result_json.isnot(None),
        ).all()

        # Collect: (dim_name, entity) -> list of {score, evidence, url_id}
        cell_data: dict[tuple[str, str], list[dict]] = {}
        for row in rows:
            try:
                result = json_mod.loads(row.result_json)
            except Exception:
                continue
            url_id = row.source_url.rstrip("/").split("/")[-1] if row.source_url else ""
            for dim in (result.get("dimensions") or []):
                if not isinstance(dim, dict):
                    continue
                name = dim.get("name", "")
                if not name:
                    continue
                for ent, sc, ev in _iter_dim_entries(dim):
                    if (sc == 0 and not dim.get("relevant")) or not ev:
                        continue
                    if configured_set and ent not in configured_set:
                        continue
                    cell_data.setdefault((name, ent), []).append({
                        "score": sc, "evidence": ev[:250], "url_id": url_id,
                    })

        if not cell_data:
            return {"cells": [], "total": 0}

        # Build parallel LLM messages — one per cell
        dim_cell_sys = _get_meta_prompt(req.project_id, "dimension_cells", "system")
        cell_keys = list(cell_data.keys())
        messages_list = []
        for dim_name, ent in cell_keys:
            items = cell_data[(dim_name, ent)]
            pos = sum(1 for it in items if it["score"] > 0)
            neg = sum(1 for it in items if it["score"] < 0)
            neu = len(items) - pos - neg
            # Sort by |score| descending so strongest sentiments come first
            items.sort(key=lambda x: abs(x["score"]), reverse=True)
            # Take up to 200 excerpts (strongest positive/negative first)
            sample = items[:200]
            lines = "\n".join(
                f"[{it['score']:+.1f}] [post:{it['url_id']}] {it['evidence']}"
                for it in sample
            )
            messages_list.append([
                {"role": "system", "content": dim_cell_sys},
                {"role": "user", "content": (
                    f"Dimension: {dim_name} | Entity: {ent} | "
                    f"Stats: {pos} positive, {neg} negative, {neu} neutral (n={len(items)})\n\n"
                    f"Evidence:\n{lines}\n\n"
                    "Return JSON:\n"
                    "{\n"
                    '  "positive_drivers": "<2-3 sentences: what people praise, with specific themes and cite post IDs>",\n'
                    '  "negative_drivers": "<2-3 sentences: what people complain about, with specific themes and cite post IDs>",\n'
                    '  "pattern": "<2-3 sentences: notable pattern or overall takeaway>"\n'
                    "}\n"
                    "If no positive/negative data, use \"N/A\"."
                )},
            ])

        logger.info(f"Dimension cells: {len(messages_list)} cells queued for LLM")

        raw_results = parallel_run_gpt(
            client, model_name, messages_list,
            response_type="json", max_tokens=1024,
            max_workers=min(req.max_workers, len(messages_list)),
        )

        output = []
        for i, (dim_name, ent) in enumerate(cell_keys):
            raw = raw_results[i] if i < len(raw_results) else None
            parsed = {}
            if isinstance(raw, dict) and "error" not in raw:
                parsed = raw
            elif isinstance(raw, str) and raw.strip():
                parsed = parse_json_string(raw, client, model_name) or {}
                if not isinstance(parsed, dict):
                    parsed = {}
            items = cell_data[(dim_name, ent)]
            pos = sum(1 for it in items if it["score"] > 0)
            neg = sum(1 for it in items if it["score"] < 0)
            output.append({
                "dimension": dim_name,
                "entity": ent,
                "n": len(items),
                "positive": pos,
                "negative": neg,
                "neutral": len(items) - pos - neg,
                "positive_drivers": parsed.get("positive_drivers", ""),
                "negative_drivers": parsed.get("negative_drivers", ""),
                "pattern": parsed.get("pattern", ""),
            })

        successful = sum(1 for c in output if c["positive_drivers"] or c["negative_drivers"])
        logger.info(f"Dimension cells: {successful}/{len(output)} cells got LLM summaries")

        # Save
        out_dir = DATA_DIR / "logs" / "meta_analysis" / str(req.run_id)
        out_dir.mkdir(parents=True, exist_ok=True)
        out_file = out_dir / "dimension_cells.json"
        out_file.write_text(
            json_mod.dumps(output, ensure_ascii=False, indent=2), encoding="utf-8"
        )

        return {
            "cells": output,
            "total": len(output),
            "saved_as": f"meta_analysis/{req.run_id}/dimension_cells.json",
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        session.close()


@router.get("/meta-analysis/dimension-cells")
def get_dimension_cells(run_id: int = Query(...)):
    """Read previously saved dimension cell summaries."""
    out_file = DATA_DIR / "logs" / "meta_analysis" / str(run_id) / "dimension_cells.json"
    if not out_file.exists():
        return {"cells": []}
    return {"cells": json_mod.loads(out_file.read_text(encoding="utf-8"))}


# ------------------------------------------------------------------
#  Dimension Name Consolidation (fix typos, map to canonical names)
# ------------------------------------------------------------------

class DimConsolidateRequest(BaseModel):
    project_id: int
    run_id: int
    model: str = "gpt-5.4-mini"
    canonical_dimensions: list[str] = Field(default_factory=list,
        description="User-specified canonical dimension names (e.g. ['Onboarding', 'Servicing', 'Retention and Value'])")


@router.post("/meta-analysis/dimension-consolidate")
def meta_dimension_consolidate(req: DimConsolidateRequest):
    """Step 1: Scan dimension results, collect unique names, LLM maps them to canonical names.

    Canonical dimension names are provided by the user in the request.
    Returns mappings + caches to disk.
    """
    from ...llm.gpt_tools import get_client, run_gpt, parse_json_string
    from ...db.models import ThreadAnalysisResult

    canonical_dims = [d.strip() for d in req.canonical_dimensions if d.strip()]
    if not canonical_dims:
        return {"error": "Please provide at least one canonical dimension name."}

    model_map = _get_model_map()
    api_cfg = model_map.get(req.model, model_map.get("gpt-5.4-mini"))
    client = get_client(api_cfg)
    model_name = api_cfg["deployment"]

    session = get_session()
    try:
        # 1. Scan all dimension results to collect unique dimension names + counts
        rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=req.run_id, analysis_type="dimension",
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == ""),
            ThreadAnalysisResult.result_json.isnot(None),
        ).all()

        dim_counts = {}  # name -> count
        for row in rows:
            try:
                result = json_mod.loads(row.result_json) if row.result_json else {}
            except Exception:
                continue
            if not isinstance(result, dict):
                continue
            for dim in (result.get("dimensions") or []):
                if not isinstance(dim, dict):
                    continue
                name = dim.get("name", "")
                if name:
                    dim_counts[name] = dim_counts.get(name, 0) + 1

        if not dim_counts:
            return {"error": "No dimension entries found in analysis results."}

        # 2. Build LLM prompt to map each found name → canonical or OMIT
        freq_lines = "\n".join(
            f"  - \"{name}\" ({count} occurrences)"
            for name, count in sorted(dim_counts.items(), key=lambda x: -x[1])
        )
        canonical_list = "\n".join(f"  - \"{d}\"" for d in canonical_dims)

        map_prompt = (
            f"You are cleaning up dimension analysis results.\n\n"
            f"The project defines these canonical dimension names:\n{canonical_list}\n\n"
            f"The LLM analysis produced the following dimension names (with occurrence counts):\n"
            f"{freq_lines}\n\n"
            f"Many of these are typos, misspellings, or variations of the canonical names "
            f"(e.g., 'Retentionship and Value', 'Retenton and Value' → 'Retention and Value').\n"
            f"Some may be irrelevant dimensions not in the canonical list.\n\n"
            f"For each found dimension name, map it to:\n"
            f"- The correct canonical name if it's a typo/variant (even if in a different language)\n"
            f"- \"OMIT\" if it doesn't match any canonical dimension and should be excluded\n\n"
            f"IMPORTANT: Canonical names that appear exactly in the found list should still be mapped to themselves.\n\n"
            f'Return JSON:\n'
            f'{{"mappings": [{{"original": "found_name", "canonical": "canonical_name_or_OMIT"}}]}}\n'
            f"Include ALL found dimension names in the output."
        )

        raw = run_gpt(client, model_name, [
            {"role": "system", "content": _get_meta_prompt(req.project_id, "dimension_consolidate", "system") or "You are a data cleanup expert. Map messy dimension names to canonical names."},
            {"role": "user", "content": map_prompt},
        ], response_type="json", max_tokens=8192)
        parsed = parse_json_string(raw, client, model_name) if raw else {}
        mappings = parsed.get("mappings", []) if isinstance(parsed, dict) else []

        # Ensure every found name is in the mappings
        mapped_originals = {m.get("original") for m in mappings}
        for name in dim_counts:
            if name not in mapped_originals:
                # Try exact match to canonical
                if name in canonical_dims:
                    mappings.append({"original": name, "canonical": name})
                else:
                    mappings.append({"original": name, "canonical": "OMIT"})

        # Augment with counts
        for m in mappings:
            m["count"] = dim_counts.get(m.get("original", ""), 0)

        result = {
            "canonical_dimensions": canonical_dims,
            "found_dimensions": len(dim_counts),
            "total_entries": sum(dim_counts.values()),
            "mappings": mappings,
            "omitted": sum(1 for m in mappings if m.get("canonical") == "OMIT"),
            "run_id": req.run_id,
        }

        # Cache to disk
        out_dir = DATA_DIR / "logs" / "meta_analysis" / str(req.run_id)
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / "dimension_consolidation.json").write_text(
            json_mod.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8"
        )

        return result

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        session.close()


@router.get("/meta-analysis/dimension-consolidation-cache/{run_id}")
def dimension_consolidation_cache(run_id: int):
    """Load cached dimension consolidation mappings (if any)."""
    cache_file = DATA_DIR / "logs" / "meta_analysis" / str(run_id) / "dimension_consolidation.json"
    if cache_file.exists():
        try:
            return json_mod.loads(cache_file.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {}


class DimApplyRequest(BaseModel):
    project_id: int
    run_id: int
    mappings: list[dict] = Field(default_factory=list,
        description='[{original, canonical}] — from consolidation step. canonical="OMIT" to drop.')


@router.post("/meta-analysis/dimension-apply")
def meta_dimension_apply(req: DimApplyRequest):
    """Apply dimension name consolidation to ThreadAnalysisResult rows.

    Adds 'consolidated_name' to each dimension entry.
    Entries mapped to 'OMIT' get consolidated_name="" so aggregation skips them.
    Sets has_consolidated_dims=1 on the AnalysisRun.
    Original dimension names are NEVER overwritten.
    """
    from ...db.models import ThreadAnalysisResult, AnalysisRun

    # Load mappings from request or disk cache
    raw_mappings = req.mappings
    if not raw_mappings:
        cache_file = DATA_DIR / "logs" / "meta_analysis" / str(req.run_id) / "dimension_consolidation.json"
        if cache_file.exists():
            try:
                cached = json_mod.loads(cache_file.read_text(encoding="utf-8"))
                raw_mappings = cached.get("mappings", [])
            except Exception:
                pass
    if not raw_mappings:
        return {"error": "No mappings provided and no cached mappings found."}

    # Build lookup: original_name → canonical_name (or "" for OMIT)
    dim_map = {}
    for m in raw_mappings:
        orig = m.get("original", "")
        canon = m.get("canonical", "")
        if orig:
            dim_map[orig] = "" if canon == "OMIT" else canon

    if not dim_map:
        return {"error": "No valid mappings provided."}

    session = get_session()
    try:
        rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=req.run_id, analysis_type="dimension",
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == ""),
            ThreadAnalysisResult.result_json.isnot(None),
        ).all()

        updated = 0
        entries_mapped = 0
        entries_omitted = 0
        for row in rows:
            try:
                result = json_mod.loads(row.result_json) if row.result_json else {}
            except Exception:
                continue
            if not isinstance(result, dict):
                continue

            changed = False
            for dim in (result.get("dimensions") or []):
                if not isinstance(dim, dict):
                    continue
                name = dim.get("name", "")
                if name in dim_map:
                    dim["consolidated_name"] = dim_map[name]
                    changed = True
                    if dim_map[name]:
                        entries_mapped += 1
                    else:
                        entries_omitted += 1

            if changed:
                row.result_json = json_mod.dumps(result, ensure_ascii=False)
                updated += 1

        # Set the flag on the AnalysisRun
        run = session.query(AnalysisRun).get(req.run_id)
        if run:
            run.has_consolidated_dims = 1

        session.commit()

        # Save apply log
        out_dir = DATA_DIR / "logs" / "meta_analysis" / str(req.run_id)
        out_dir.mkdir(parents=True, exist_ok=True)
        log_data = {
            "mappings_applied": len(dim_map),
            "rows_updated": updated,
            "total_rows": len(rows),
            "entries_mapped": entries_mapped,
            "entries_omitted": entries_omitted,
            "run_id": req.run_id,
        }
        (out_dir / "dimension_apply_log.json").write_text(
            json_mod.dumps(log_data, ensure_ascii=False, indent=2), encoding="utf-8"
        )

        return log_data
    except Exception as e:
        session.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        session.close()


# ---------- Entity name consolidation ----------

class EntityConsolidateRequest(MetaRequest):
    frequency: list[dict] = Field(default_factory=list, description="[{entity_name, entity_type, count}]")
    context_hint: str = Field("", description="Optional domain context for the LLM")


_entity_map_progress: dict[int, dict] = {}
_entity_map_lock = _threading.Lock()


class EntityMapRequest(MetaRequest):
    frequency: list[dict] = Field(default_factory=list, description="[{entity_name, entity_type, count}]")
    canonical_entities: list[dict] = Field(default_factory=list, description="[{canonical_name, variants, entity_type}]")


class EntityApplyRequest(MetaRequest):
    mappings: list[dict] = Field(default_factory=list, description="[{original, canonical_name}]")
    omit_unmapped: bool = Field(True, description="If true, entities mapped to OMIT get canonical_name set to empty string")


@router.post("/meta-analysis/entity-frequency")
def meta_entity_frequency(req: MetaRequest):
    """Step 1: Frequency table of entity names.
    Sources: PostEntity table first, falls back to ThreadAnalysisResult (entity_sentiment) items."""
    from ...db.models import PostEntity, ThreadAnalysisResult
    from sqlalchemy import func as sa_func
    session = get_session()
    try:
        # Try PostEntity table first
        pe_count = session.query(sa_func.count(PostEntity.id)).filter_by(analysis_run_id=req.run_id).scalar()
        if pe_count > 0:
            rows = session.query(
                PostEntity.entity_name,
                PostEntity.entity_type,
                sa_func.count(PostEntity.id).label("cnt"),
                sa_func.avg(PostEntity.sentiment_score).label("avg_score"),
            ).filter_by(analysis_run_id=req.run_id).group_by(
                PostEntity.entity_name, PostEntity.entity_type
            ).order_by(sa_func.count(PostEntity.id).desc()).all()

            freq = [{"entity_name": r.entity_name, "entity_type": r.entity_type or "",
                     "count": r.cnt, "avg_score": round(r.avg_score or 0, 3)} for r in rows]
        else:
            # Fall back to ThreadAnalysisResult entity_sentiment items
            tar_rows = session.query(ThreadAnalysisResult).filter_by(
                analysis_run_id=req.run_id, analysis_type="entity_sentiment"
            ).all()
            entity_counts: dict[str, dict] = {}  # name -> {type, count, score_sum}
            for row in tar_rows:
                try:
                    result = json_mod.loads(row.result_json) if row.result_json else {}
                except Exception:
                    continue
                for it in (result.get("items") or []):
                    name = it.get("entity") or it.get("entity_name") or ""
                    if not name:
                        continue
                    if name not in entity_counts:
                        entity_counts[name] = {"type": "", "count": 0, "score_sum": 0.0}
                    entity_counts[name]["count"] += 1
                    entity_counts[name]["score_sum"] += float(it.get("score") or 0)
                    # Guess entity type from sentiment/role if available
                    if not entity_counts[name]["type"]:
                        entity_counts[name]["type"] = it.get("entity_type") or ""
            freq = sorted([
                {"entity_name": name, "entity_type": d["type"],
                 "count": d["count"],
                 "avg_score": round(d["score_sum"] / d["count"], 3) if d["count"] else 0}
                for name, d in entity_counts.items()
            ], key=lambda x: -x["count"])

        result = {
            "total_unique": len(freq),
            "total_mentions": sum(f["count"] for f in freq),
            "frequency": freq,
        }
        out_dir = DATA_DIR / "logs" / "meta_analysis" / str(req.run_id)
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / "entity_frequency.json").write_text(
            json_mod.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        return result
    finally:
        session.close()


@router.post("/meta-analysis/entity-consolidate")
def meta_entity_consolidate(req: EntityConsolidateRequest):
    """Step 2: LLM groups variant entity names into canonical entities."""
    from ...llm.gpt_config import azure_api_5_4_mini
    from ...llm.gpt_tools import get_client, run_gpt, parse_json_string

    freq = req.frequency
    if not freq:
        return {"error": "No frequency data. Run entity-frequency first."}

    sys_prompt = _get_meta_prompt(req.project_id, "entity_consolidate", "system")
    client = get_client(azure_api_5_4_mini)
    model = azure_api_5_4_mini["deployment"]

    entity_lines = "\n".join(
        f"  {item['entity_name']} (type={item.get('entity_type','')}, mentions={item['count']})"
        for item in freq
    )
    user_prompt = (
        "Below is a frequency table of entity names extracted from social media posts.\n"
        "Many entries are variant spellings, abbreviations, or casing differences of the same real entity "
        "(e.g. 'Wells Fargo', 'WF', 'wells fargo', 'Wells Fargo & Co' should all map to 'Wells Fargo').\n\n"
        f"Entities ({len(freq)} unique names):\n{entity_lines}\n\n"
        "Group them into canonical entities. For each canonical entity:\n"
        "- Pick the most common / formal / official spelling as the canonical name\n"
        "- List all variant names (including the canonical itself) as 'variants'\n"
        "- Assign an entity_type: company, person, product, brand, org, other\n"
        "- Only group names that genuinely refer to the same real-world entity\n"
        "- Entities that have no variants should still appear as a single-variant group\n"
    )
    if req.context_hint:
        user_prompt += f"- Domain context: {req.context_hint}\n"
    user_prompt += (
        "\nReturn JSON:\n"
        '{"canonical_entities": [\n'
        '  {"canonical_name": "Wells Fargo", "variants": ["Wells Fargo", "WF", "wells fargo"], "entity_type": "company"}\n'
        "]}\n"
    )

    raw = run_gpt(client, model, [
        {"role": "system", "content": sys_prompt},
        {"role": "user", "content": user_prompt},
    ], response_type="json", max_tokens=16000)
    parsed = parse_json_string(raw, client, model) if raw else {}
    canonical = parsed.get("canonical_entities", []) if isinstance(parsed, dict) else []

    result = {
        "canonical_entities": canonical,
        "canonical_count": len(canonical),
        "original_count": len(freq),
    }
    out_dir = DATA_DIR / "logs" / "meta_analysis" / str(req.run_id)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "entity_canonical.json").write_text(
        json_mod.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    return result


@router.post("/meta-analysis/entity-map")
def meta_entity_map(req: EntityMapRequest, background_tasks: BackgroundTasks):
    """Step 3: Build mapping from every variant → canonical name (batched LLM for large sets)."""
    if not req.canonical_entities:
        return {"error": "No canonical entities. Run entity-consolidate first."}
    if not req.frequency:
        return {"error": "No frequency data."}

    all_entities = [item["entity_name"] for item in req.frequency]
    with _entity_map_lock:
        _entity_map_progress[req.run_id] = {
            "state": "running", "done": 0, "total": len(all_entities),
            "mappings": [], "canonical_entities": req.canonical_entities,
        }
    background_tasks.add_task(
        _run_entity_mapping, req.run_id, req.project_id,
        all_entities, req.canonical_entities, req.frequency,
    )
    return {"state": "running", "total": len(all_entities)}


@router.get("/meta-analysis/entity-map-progress/{run_id}")
def entity_map_progress(run_id: int):
    with _entity_map_lock:
        return _entity_map_progress.get(run_id, {"state": "idle", "done": 0, "total": 0})


@router.get("/meta-analysis/entity-consolidation-cache/{run_id}")
def entity_consolidation_cache(run_id: int):
    """Load cached results from entity consolidation steps."""
    cache_dir = DATA_DIR / "logs" / "meta_analysis" / str(run_id)
    result: dict = {}
    for key, fname in [("frequency", "entity_frequency.json"),
                       ("canonical", "entity_canonical.json"),
                       ("mappings", "entity_consolidation.json")]:
        fpath = cache_dir / fname
        if fpath.exists():
            try:
                result[key] = json_mod.loads(fpath.read_text(encoding="utf-8"))
            except Exception:
                pass
    return result


def _run_entity_mapping(run_id: int, project_id: int, all_entities: list[str],
                        canonical_entities: list[dict], frequency: list[dict]):
    """Background task: map entity names to canonical names in batches."""
    from ...llm.gpt_config import azure_api_5_4_mini
    from ...llm.gpt_tools import get_client, run_gpt, parse_json_string

    client = get_client(azure_api_5_4_mini)
    model = azure_api_5_4_mini["deployment"]

    # Build the canonical list string
    canon_list_str = "\n".join(
        f"  - {ce['canonical_name']} ({ce.get('entity_type','')}) — variants: {', '.join(ce.get('variants', []))}"
        for ce in canonical_entities
    )

    BATCH = 150
    mappings = []
    progress = _entity_map_progress[run_id]

    for i in range(0, len(all_entities), BATCH):
        batch = all_entities[i:i + BATCH]
        entity_list_str = "\n".join(f"  - {e}" for e in batch)
        map_prompt = (
            f"Map each entity name below to exactly one canonical entity.\n\n"
            f"Canonical entities:\n{canon_list_str}\n\n"
            f"Entity names to map:\n{entity_list_str}\n\n"
            'Return JSON:\n{"mappings": [{"original": "entity_name", "canonical_name": "canonical_or_OMIT"}]}\n'
            "Include ALL entity names in the output.\n"
            "Use ONLY canonical names from the list above.\n"
            'If an entity name does NOT match any canonical entity (e.g. generic terms like "lenders", '
            '"mortgage broker", product names, roles, or concepts that are not named entities in the list), '
            'set canonical_name to "OMIT".'
        )
        try:
            raw = run_gpt(client, model, [
                {"role": "system", "content": "You are a named-entity resolution expert. Map each entity name to its canonical form."},
                {"role": "user", "content": map_prompt},
            ], response_type="json", max_tokens=max(20000, len(batch) * 80))
            parsed = parse_json_string(raw, client, model) if raw else {}
            batch_mappings = parsed.get("mappings", []) if isinstance(parsed, dict) else []
            mappings.extend(batch_mappings)
        except Exception as e:
            import logging
            logging.getLogger(__name__).error(f"Entity mapping batch error: {e}")
        progress["done"] = min(i + BATCH, len(all_entities))
        progress["mappings"] = mappings

    # Catch unmapped entities — mark as OMIT
    mapped_set = {m.get("original") for m in mappings}
    for entity in all_entities:
        if entity not in mapped_set:
            mappings.append({"original": entity, "canonical_name": "OMIT"})

    # Save to disk
    out_dir = DATA_DIR / "logs" / "meta_analysis" / str(run_id)
    out_dir.mkdir(parents=True, exist_ok=True)
    payload = {
        "canonical_entities": canonical_entities,
        "mappings": mappings,
        "canonical_count": len(canonical_entities),
        "original_count": len(all_entities),
        "run_id": run_id,
    }
    (out_dir / "entity_consolidation.json").write_text(
        json_mod.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    progress["state"] = "done"
    progress["mappings"] = mappings


@router.post("/meta-analysis/entity-apply")
def meta_entity_apply(req: EntityApplyRequest):
    """Step 4: Apply entity consolidation.
    Updates PostEntity.canonical_name AND adds consolidated_entity_name to ThreadAnalysisResult items."""
    from ...db.models import PostEntity, ThreadAnalysisResult, AnalysisRun

    raw_mappings = req.mappings
    if not raw_mappings:
        cache_file = DATA_DIR / "logs" / "meta_analysis" / str(req.run_id) / "entity_consolidation.json"
        if cache_file.exists():
            try:
                cached = json_mod.loads(cache_file.read_text(encoding="utf-8"))
                raw_mappings = cached.get("mappings", [])
            except Exception:
                pass
    if not raw_mappings:
        return {"error": "No mappings provided and no cache found. Run steps 2-3 first."}

    entity_map: dict[str, str] = {}
    omit_set: set[str] = set()
    for m in raw_mappings:
        orig = m.get("original", "")
        canon = m.get("canonical_name", "")
        if not orig:
            continue
        if canon == "OMIT":
            omit_set.add(orig)
            if req.omit_unmapped:
                entity_map[orig] = ""  # empty = omitted
        elif canon:
            entity_map[orig] = canon

    if not entity_map and not omit_set:
        return {"error": "No valid mappings."}

    session = get_session()
    try:
        # Update PostEntity.canonical_name
        entities = session.query(PostEntity).filter_by(analysis_run_id=req.run_id).all()
        entity_rows_updated = 0
        for ent in entities:
            if ent.entity_name in entity_map:
                canon = entity_map[ent.entity_name]
                if canon != ent.canonical_name:
                    ent.canonical_name = canon
                    entity_rows_updated += 1

        # Update ThreadAnalysisResult (entity_sentiment type): add consolidated_entity_name
        results = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=req.run_id,
            analysis_type="entity_sentiment"
        ).all()
        tar_updated = 0
        for row in results:
            try:
                result = json_mod.loads(row.result_json) if row.result_json else {}
            except Exception:
                continue
            if not isinstance(result, dict):
                continue
            changed = False
            for it in (result.get("items") or []):
                old_name = it.get("entity") or it.get("entity_name") or ""
                if old_name in entity_map:
                    canon = entity_map[old_name]
                    it["consolidated_entity_name"] = canon if canon else "OMIT"
                    changed = True
            if changed:
                row.result_json = json_mod.dumps(result, ensure_ascii=False)
                tar_updated += 1

        # Set flag
        run = session.query(AnalysisRun).get(req.run_id)
        if run:
            run.has_consolidated_entities = 1

        session.commit()

        log_data = {
            "mappings_applied": len(entity_map),
            "omitted": len(omit_set),
            "entity_rows_updated": entity_rows_updated,
            "total_entity_rows": len(entities),
            "result_rows_updated": tar_updated,
            "total_result_rows": len(results),
            "run_id": req.run_id,
        }
        out_dir = DATA_DIR / "logs" / "meta_analysis" / str(req.run_id)
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / "entity_apply_log.json").write_text(
            json_mod.dumps(log_data, ensure_ascii=False, indent=2), encoding="utf-8")
        return log_data
    except Exception as e:
        session.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        session.close()


# ---------- Heatmap cell insights meta-analysis (batch for target entity) ----------

class HeatmapCellBatchRequest(BaseModel):
    project_id: int
    run_id: int
    source_level: str = "all"  # "all", "post", "comment"
    entity_scope: str = "all"  # "all" = every entity, "target" = target company only
    target_entity: str = ""  # Override target entity (uses consolidated name if available)
    model: str = "gpt-5.4-mini"
    x_mode: str = "topics"
    max_workers: int = 6


@router.post("/meta-analysis/heatmap-cells")
def meta_heatmap_cells(req: HeatmapCellBatchRequest):
    """Pre-generate AI insights for every entity × topic cell in the heatmap.

    Collects entity_sentiment + topic data, builds one LLM call per cell,
    runs in parallel, and saves to heatmap_cell_insights.json.
    """
    from ...llm.gpt_tools import get_client, parallel_run_gpt, parse_json_string
    from ...db.models import ThreadAnalysisResult, Project, RawPost, Keyword
    from ...api.routes.analysis import (
        _heatmap_cell_key, _load_heatmap_cell_cache, _save_heatmap_cell_cache,
    )
    import datetime as _dt

    model_map = _get_model_map()
    api_cfg = model_map.get(req.model, model_map.get("gpt-5.4-mini"))
    client = get_client(api_cfg)
    deployment = api_cfg["deployment"]

    session = get_session()
    try:
        project = session.query(Project).get(req.project_id)

        # Resolve effective target entity: explicit override > project config
        target = req.target_entity.strip() or ((project.target_company or "").strip() if project else "")

        # Build entity list: target + all competitors (or target only), with data fallback
        from ...api.routes.analysis import _build_entity_list_from_project, _discover_entities_from_data
        entity_list = _build_entity_list_from_project(project)
        if not entity_list:
            entity_list = _discover_entities_from_data(session, req.run_id)
        if req.entity_scope == "target" and target:
            entity_list = [target]
        if not entity_list:
            raise HTTPException(400, "No entities found")

        # 1. Collect entity_sentiment scores for ALL entities
        es_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=req.run_id, analysis_type="entity_sentiment"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()

        entity_set = set(entity_list)
        level_filter = "thread" if req.source_level == "post" else req.source_level
        # url_scores[entity][url] = [{"score", "evidence"}]
        url_scores_by_entity: dict[str, dict[str, list[dict]]] = {e: {} for e in entity_list}
        for row in es_rows:
            try:
                result = json_mod.loads(row.result_json) if row.result_json else {}
            except Exception:
                continue
            for it in result.get("items") or []:
                if not isinstance(it, dict):
                    continue
                ent = it.get("entity", "")
                if ent not in entity_set:
                    continue
                if req.source_level != "all" and it.get("source_type", "") != level_filter:
                    continue
                sc = it.get("score")
                if sc is not None:
                    url_scores_by_entity[ent].setdefault(row.source_url, []).append({
                        "score": sc,
                        "evidence": it.get("evidence", "")[:300],
                    })

        # 2. Map URLs to topic labels
        use_consolidated = req.x_mode == "consolidated_tags"
        url_labels: dict[str, set] = {}
        if req.x_mode in ("consolidated_tags", "topics"):
            tt_rows = session.query(ThreadAnalysisResult).filter_by(
                analysis_run_id=req.run_id, analysis_type="topic_tagging"
            ).filter(
                (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
            ).all()
            for row in tt_rows:
                try:
                    res = json_mod.loads(row.result_json) if row.result_json else {}
                except Exception:
                    continue
                for it in res.get("items") or []:
                    if not isinstance(it, dict):
                        continue
                    tag = (it.get("consolidated_tag") if use_consolidated else None) or it.get("tag", "")
                    if tag:
                        url_labels.setdefault(row.source_url, set()).add(tag)
                for fc in res.get("flagged_comments") or []:
                    if not isinstance(fc, dict):
                        continue
                    topics = (fc.get("consolidated_topics") if use_consolidated else None) or fc.get("topics") or []
                    for t in topics:
                        url_labels.setdefault(row.source_url, set()).add(t)
        else:
            is_phrase = req.x_mode == "phrases"
            all_urls = set()
            for ent_urls in url_scores_by_entity.values():
                all_urls.update(ent_urls.keys())
            if all_urls:
                rp_rows = session.query(RawPost.id, RawPost.source_url).filter(
                    RawPost.source_url.in_(list(all_urls))
                ).all()
                pid_to_url = {pid: surl for pid, surl in rp_rows}
                all_pids = set(pid_to_url.keys())
                if all_pids:
                    if is_phrase:
                        kw_rows = session.query(Keyword.raw_post_id, Keyword.phrase).filter(
                            Keyword.is_phrase == True, Keyword.phrase != "",
                            Keyword.raw_post_id.in_(list(all_pids)),
                            Keyword.tfidf_score > 0,
                        ).all()
                        for pid, phrase in kw_rows:
                            surl = pid_to_url.get(pid)
                            if surl:
                                url_labels.setdefault(surl, set()).add(phrase)
                    else:
                        kw_rows = session.query(Keyword.raw_post_id, Keyword.word).filter(
                            Keyword.is_phrase == False, Keyword.word != "",
                            Keyword.raw_post_id.in_(list(all_pids)),
                            Keyword.tfidf_score > 0,
                        ).all()
                        for pid, word in kw_rows:
                            surl = pid_to_url.get(pid)
                            if surl:
                                url_labels.setdefault(surl, set()).add(word)

        # 3. Build cell evidence: (entity, topic) -> [evidence items]
        cell_evidence: dict[tuple[str, str], list[dict]] = {}
        for entity in entity_list:
            url_scores = url_scores_by_entity.get(entity, {})
            for url, scores in url_scores.items():
                labels = url_labels.get(url, set())
                url_id = url.rstrip("/").split("/")[-1]
                for label in labels:
                    cell_evidence.setdefault((entity, label), [])
                    for s in scores:
                        cell_evidence[(entity, label)].append({
                            "score": s["score"],
                            "evidence": s["evidence"],
                            "url_id": url_id,
                        })

        if not cell_evidence:
            return {"total": 0, "new": 0, "cached": 0, "message": "No matching topic data"}

        # 4. Check cache, skip already-generated
        cache = _load_heatmap_cell_cache(req.run_id, req.source_level)
        cells_to_run = []  # [(entity, topic)]
        for (entity, topic) in cell_evidence:
            key = _heatmap_cell_key(entity, topic)
            if key not in cache:
                cells_to_run.append((entity, topic))

        cached_count = len(cell_evidence) - len(cells_to_run)
        if not cells_to_run:
            return {"total": len(cell_evidence), "new": 0, "cached": cached_count}

        # 5. Build LLM calls
        sys_prompt = (
            "You are a social media analyst. Summarize a heatmap cell (entity × topic) "
            "from Reddit posts. Be crisp and specific.\n"
            "Return JSON with keys:\n"
            '  "positive_drivers": "1-2 sentences on what people praise, cite [post:ID]",\n'
            '  "negative_drivers": "1-2 sentences on what people complain about, cite [post:ID]",\n'
            '  "pattern": "1 sentence overall takeaway",\n'
            '  "key_quotes": ["up to 3 short representative quotes with [post:ID]"]\n'
            'If no positive or negative, use "N/A".'
        )

        messages_list = []
        for entity, topic in cells_to_run:
            items = cell_evidence[(entity, topic)]
            pos = sum(1 for e in items if e["score"] > 0)
            neg = sum(1 for e in items if e["score"] < 0)
            neu = len(items) - pos - neg
            sample = items[:60]
            lines = "\n".join(
                f"[{e['score']:+.1f}] [post:{e['url_id']}] {e['evidence']}"
                for e in sample
            )
            messages_list.append([
                {"role": "system", "content": sys_prompt},
                {"role": "user", "content": (
                    f"Entity: {entity} | Topic: {topic}\n"
                    f"Stats: {pos} positive, {neg} negative, {neu} neutral (n={len(items)})\n\n"
                    f"Evidence:\n{lines}"
                )},
            ])

        logger.info(f"Heatmap cells: {len(messages_list)} cells queued for LLM ({len(entity_list)} entities)")
        for idx, (ent, top) in enumerate(cells_to_run):
            ev_count = len(cell_evidence[(ent, top)])
            print(f"  [{idx+1}/{len(cells_to_run)}] {ent} x {top} ({ev_count} evidence items)")

        raw_results = parallel_run_gpt(
            client, deployment, messages_list,
            response_type="json", max_tokens=600,
            max_workers=min(req.max_workers, len(messages_list)),
        )

        print(f"LLM calls complete. Parsing {len(raw_results)} results...")

        now = _dt.datetime.utcnow().isoformat()
        new_count = 0
        for i, (entity, topic) in enumerate(cells_to_run):
            raw = raw_results[i] if i < len(raw_results) else None
            parsed = {}
            if isinstance(raw, dict) and "error" not in raw:
                parsed = raw
            elif isinstance(raw, str) and raw.strip():
                parsed = parse_json_string(raw, client, deployment) or {}
                if not isinstance(parsed, dict):
                    parsed = {}

            items = cell_evidence[(entity, topic)]
            pos = sum(1 for e in items if e["score"] > 0)
            neg = sum(1 for e in items if e["score"] < 0)

            key = _heatmap_cell_key(entity, topic)
            cache[key] = {
                "key": key,
                "entity": entity,
                "topic": topic,
                "post_count": len(set(e["url_id"] for e in items)),
                "evidence_count": len(items),
                "positive": pos,
                "negative": neg,
                "neutral": len(items) - pos - neg,
                "positive_drivers": parsed.get("positive_drivers", ""),
                "negative_drivers": parsed.get("negative_drivers", ""),
                "pattern": parsed.get("pattern", ""),
                "key_quotes": parsed.get("key_quotes", []),
                "model": req.model,
                "created_at": now,
                "batch": True,
            }
            if parsed.get("positive_drivers") or parsed.get("negative_drivers"):
                new_count += 1
            pos_mark = "+" if parsed.get("positive_drivers") else "-"
            neg_mark = "+" if parsed.get("negative_drivers") else "-"
            print(f"  OK [{i+1}/{len(cells_to_run)}] {entity} x {topic} - {pos_mark}pos {neg_mark}neg")

        _save_heatmap_cell_cache(req.run_id, cache, req.source_level)
        print(f"\nHeatmap AI complete: {new_count} new, {cached_count} cached, {len(cell_evidence)} total")

        return {"total": len(cell_evidence), "new": new_count, "cached": cached_count}
    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Heatmap cell batch failed")
        raise HTTPException(500, str(e))
    finally:
        session.close()


# ---------- Dimension cell tags meta-analysis ----------

class DimensionCellTagsRequest(BaseModel):
    project_id: int
    run_id: int
    model: str = "gpt-5.4-mini"
    max_workers: int = 6
    target_only: bool = False
    target_entity: str = ""  # Override target entity (uses consolidated name if available)


@router.post("/meta-analysis/dimension-cell-tags")
def meta_dimension_cell_tags(req: DimensionCellTagsRequest):
    """For every dimension x entity cell, tag each thread with 1-3 short topic labels.

    Saved to disk for instant retrieval.  The frontend uses these tags
    as filterable facets inside the drill-down drawer.
    """
    from ...llm.gpt_tools import get_client, parallel_run_gpt, parse_json_string
    from ...db.models import ThreadAnalysisResult, Project

    model_map = _get_model_map()
    api_cfg = model_map.get(req.model, model_map.get("gpt-5.4-mini"))
    client = get_client(api_cfg)
    model_name = api_cfg["deployment"]

    session = get_session()
    try:
        # Resolve configured entities
        project = session.query(Project).get(req.project_id)
        from ...api.routes.analysis import _build_entity_list_from_project, _discover_entities_from_data
        configured = _build_entity_list_from_project(project)
        if not configured:
            configured = _discover_entities_from_data(session, req.run_id)
        configured_set = set(configured) if configured else None

        # Resolve effective target entity: explicit override > project config
        target = req.target_entity.strip() or (project.target_company or "" if project else "")

        # If target_only, restrict to just the target entity
        if req.target_only and target:
            configured_set = {target}

        # Load dimension rows
        rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=req.run_id, analysis_type="dimension",
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == ""),
            ThreadAnalysisResult.result_json.isnot(None),
        ).all()

        # Collect: (dim_name, entity) -> list of {score, evidence, url_id, source_url}
        cell_data: dict[tuple[str, str], list[dict]] = {}
        for row in rows:
            try:
                result = json_mod.loads(row.result_json)
            except Exception:
                continue
            url_id = row.source_url.rstrip("/").split("/")[-1] if row.source_url else ""
            for dim in (result.get("dimensions") or []):
                if not isinstance(dim, dict):
                    continue
                name = dim.get("name", "")
                if not name:
                    continue
                for ent, sc, ev in _iter_dim_entries(dim):
                    if (sc == 0 and not dim.get("relevant")) or not ev:
                        continue
                    if configured_set and ent not in configured_set:
                        continue
                    cell_data.setdefault((name, ent), []).append({
                        "score": sc,
                        "evidence": ev[:300],
                        "url_id": url_id,
                        "source_url": row.source_url,
                    })

        if not cell_data:
            return {"cells": [], "total": 0}

        # Build parallel LLM messages -- one per cell
        dim_tag_sys = _get_meta_prompt(req.project_id, "dimension_cell_tags", "system")
        cell_keys = list(cell_data.keys())
        messages_list = []
        for dim_name, ent in cell_keys:
            items = cell_data[(dim_name, ent)]
            sample = items[:80]
            lines = "\n".join(
                f"[{it['score']:+.1f}] [post:{it['url_id']}] {it['evidence']}"
                for it in sample
            )
            messages_list.append([
                {"role": "system", "content": dim_tag_sys},
                {"role": "user", "content": (
                    f"Dimension: {dim_name} | Entity: {ent}\n\n"
                    f"Posts:\n{lines}\n\n"
                    "Return JSON array:\n"
                    "[\n"
                    '  {"post_id": "<url_id>", "tags": ["tag1", "tag2"]},\n'
                    "  ...\n"
                    "]\n"
                    "Rules:\n"
                    "- Tags should be lowercase, 2-4 words\n"
                    "- Focus on concrete themes (e.g. 'mobile app issues', 'fee complaints', 'helpful staff')\n"
                    "- Only tag about the entity's role/performance, not general topics\n"
                    "- Include ALL posts from the list above"
                )},
            ])

        logger.info(f"Dimension cell tags: {len(messages_list)} cells queued for LLM")

        raw_results = parallel_run_gpt(
            client, model_name, messages_list,
            response_type="json", max_tokens=8000,
            max_workers=min(req.max_workers, len(messages_list)),
        )

        def _extract_tag_rows(value):
            if isinstance(value, list):
                if any(isinstance(row, dict) for row in value):
                    return value
                return []
            if isinstance(value, dict):
                for key in ("tags", "posts", "results", "items"):
                    rows = value.get(key)
                    extracted = _extract_tag_rows(rows)
                    if extracted:
                        return extracted
                for rows in value.values():
                    extracted = _extract_tag_rows(rows)
                    if extracted:
                        return extracted
            return []

        output = []
        for i, (dim_name, ent) in enumerate(cell_keys):
            raw = raw_results[i] if i < len(raw_results) else None
            parsed = []
            if isinstance(raw, list):
                parsed = raw
            elif isinstance(raw, str) and raw.strip():
                p = parse_json_string(raw, client, model_name)
                parsed = _extract_tag_rows(p)
            elif isinstance(raw, dict) and "error" not in raw:
                parsed = _extract_tag_rows(raw)

            # Build per-thread tag map
            thread_tags: dict[str, list[str]] = {}
            all_tags: set[str] = set()
            for entry in parsed:
                if not isinstance(entry, dict):
                    continue
                pid = str(entry.get("post_id", ""))
                tags = entry.get("tags", [])
                if pid and isinstance(tags, list):
                    clean = [t.strip().lower() for t in tags if isinstance(t, str) and t.strip()]
                    thread_tags[pid] = clean
                    all_tags.update(clean)

            output.append({
                "dimension": dim_name,
                "entity": ent,
                "thread_tags": thread_tags,
                "all_tags": sorted(all_tags),
                "n_tagged": len(thread_tags),
                "n_total": len(cell_data[(dim_name, ent)]),
            })

        successful = sum(1 for c in output if c["n_tagged"] > 0)
        logger.info(f"Dimension cell tags: {successful}/{len(output)} cells tagged")

        # Save
        out_dir = DATA_DIR / "logs" / "meta_analysis" / str(req.run_id)
        out_dir.mkdir(parents=True, exist_ok=True)
        out_file = out_dir / "dimension_cell_tags.json"
        out_file.write_text(
            json_mod.dumps(output, ensure_ascii=False, indent=2), encoding="utf-8"
        )

        return {
            "cells": output,
            "total": len(output),
            "saved_as": f"meta_analysis/{req.run_id}/dimension_cell_tags.json",
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        session.close()


@router.get("/meta-analysis/dimension-cell-tags")
def get_dimension_cell_tags(run_id: int = Query(...)):
    """Read previously saved dimension cell tags."""
    out_file = DATA_DIR / "logs" / "meta_analysis" / str(run_id) / "dimension_cell_tags.json"
    if not out_file.exists():
        return {"cells": []}
    return {"cells": json_mod.loads(out_file.read_text(encoding="utf-8"))}


# ---------------------------------------------------------------------------
# Batch: Target vs all competitors on every dimension
# ---------------------------------------------------------------------------

class DimensionPairBatchRequest(BaseModel):
    project_id: int
    run_id: int
    target_entity: str = ""  # Override target entity (uses consolidated name if available)
    model: str = "gpt-5.4-mini"
    max_workers: int = 4


@router.post("/meta-analysis/dimension-pair-batch")
def meta_dimension_pair_batch(req: DimensionPairBatchRequest):
    """Pre-run entity pair comparisons: target vs every competitor for each dimension.

    Results are stored in the same file as ad-hoc comparisons so the frontend
    can display them seamlessly.
    """
    from ...llm.gpt_tools import get_client, parallel_run_gpt
    from ...db.models import ThreadAnalysisResult, Project
    from ...api.routes.analysis import (
        _iter_dimension_entries, _dim_pair_key, _load_dim_pair_cache, _save_dim_pair_cache,
    )
    from datetime import datetime, timezone

    model_map = _get_model_map()
    api_cfg = model_map.get(req.model, model_map.get("gpt-5.4-mini"))
    client = get_client(api_cfg)
    model_name = api_cfg["deployment"]

    session = get_session()
    try:
        project = session.query(Project).get(req.project_id)
        # Resolve effective target entity: explicit override > project config
        target = req.target_entity.strip() or ((project.target_company or "").strip() if project else "")
        if not target:
            raise HTTPException(status_code=400, detail="No target entity specified and project has no target company")
        # Resolve competitor list from project config or data
        from ...api.routes.analysis import _build_entity_list_from_project, _discover_entities_from_data
        all_entities = _build_entity_list_from_project(project)
        if not all_entities:
            all_entities = _discover_entities_from_data(session, req.run_id)
        competitors = [e for e in all_entities if e != target]
        if not competitors:
            raise HTTPException(status_code=400, detail="No other entities found to compare against")

        # Load dimension data
        rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=req.run_id, analysis_type="dimension",
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == ""),
            ThreadAnalysisResult.result_json.isnot(None),
        ).all()

        # Collect evidence: (dimension, entity) -> [snippets]
        evidence_map = {}  # (dim_name, entity) -> list[str]
        dim_names = set()
        for row in rows:
            try:
                result = json_mod.loads(row.result_json)
            except Exception:
                continue
            url_id = row.source_url.rstrip("/").split("/")[-1] if row.source_url else ""
            for dim in (result.get("dimensions") or []):
                if not isinstance(dim, dict):
                    continue
                name = dim.get("name", "")
                if not name:
                    continue
                dim_names.add(name)
                ev_text = dim.get("evidence", "")
                for ent, sc, _e in _iter_dimension_entries(dim):
                    if sc == 0 and not dim.get("relevant"):
                        continue
                    if ent == target or ent in competitors:
                        evidence_map.setdefault((name, ent), []).append(
                            f"[post:{url_id}] (score {sc:+.1f}) {ev_text[:300]}"
                        )

        # Load existing cache (skip already-computed pairs)
        cache = _load_dim_pair_cache(req.run_id)

        # Build jobs: target vs each competitor for each dimension
        jobs = []
        for dim_name in sorted(dim_names):
            for comp in competitors:
                key = _dim_pair_key(dim_name, target, comp)
                if key in cache:
                    continue  # already done
                ev_a = evidence_map.get((dim_name, target), [])
                ev_b = evidence_map.get((dim_name, comp), [])
                if not ev_a and not ev_b:
                    continue
                jobs.append({
                    "key": key,
                    "dimension": dim_name,
                    "entity_a": target,
                    "entity_b": comp,
                    "ev_a": ev_a,
                    "ev_b": ev_b,
                })

        if not jobs:
            return {"total": 0, "new": 0, "cached": len(cache), "message": "All pairs already computed"}

        logger.info(f"Dimension pair batch: {len(jobs)} pairs to compute")

        system_prompt = (
            "You are a senior analyst writing a succinct comparison of two entities "
            "on a specific dimension from social media sentiment data.\n"
            "Rules:\n"
            "- Use markdown formatting with ##/### headers and bullet points\n"
            "- Be concise: 150-250 words total\n"
            "- Start with a one-sentence verdict\n"
            "- Then list 2-4 key differentiators as bullets\n"
            "- Note nuances where one entity is better on some aspects but not others\n"
            "- Cite [post:ID] sparingly — only the most illustrative examples\n"
            f"Target company: {target}"
        )

        messages_list = []
        for job in jobs:
            user = (
                f"Compare **{job['entity_a']}** vs **{job['entity_b']}** on "
                f"the dimension **{job['dimension']}**.\n\n"
                f"--- Evidence for {job['entity_a']} ({len(job['ev_a'])} excerpts) ---\n"
                + "\n".join(job["ev_a"][:120]) + "\n\n"
                f"--- Evidence for {job['entity_b']} ({len(job['ev_b'])} excerpts) ---\n"
                + "\n".join(job["ev_b"][:120])
            )
            messages_list.append([
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user},
            ])

        raw_results = parallel_run_gpt(
            client, model_name, messages_list,
            response_type="text", max_tokens=1024,
            max_workers=min(req.max_workers, len(messages_list)),
        )

        now = datetime.now(timezone.utc).isoformat()
        new_count = 0
        for i, job in enumerate(jobs):
            answer = raw_results[i] if i < len(raw_results) else "Error: no response"
            if isinstance(answer, dict) and "error" in answer:
                answer = f"Error: {answer.get('error', 'unknown')}"
            cache[job["key"]] = {
                "key": job["key"],
                "dimension": job["dimension"],
                "entity_a": job["entity_a"],
                "entity_b": job["entity_b"],
                "evidence_count_a": len(job["ev_a"]),
                "evidence_count_b": len(job["ev_b"]),
                "answer": answer,
                "model": req.model,
                "custom_prompt": "",
                "created_at": now,
                "cached": False,
                "batch": True,
            }
            new_count += 1

        _save_dim_pair_cache(req.run_id, cache)
        logger.info(f"Dimension pair batch: {new_count} new comparisons saved")

        return {"total": len(cache), "new": new_count, "cached": len(cache) - new_count}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        session.close()


# ------------------------------------------------------------------
#  Result Repair — scan, fix, and re-validate analysis result rows
# ------------------------------------------------------------------

class RepairScanRequest(BaseModel):
    run_id: int


class RepairFixRequest(BaseModel):
    run_id: int
    model: str = "gpt-5.4-mini"
    max_workers: int = 4


def _classify_result_row(row) -> str:
    """Classify a ThreadAnalysisResult row's health.
    Returns: 'ok', 'parse_error', 'bad_items', 'error_truncated', 'error_other'."""
    if row.error and "truncated" in row.error.lower():
        return "error_truncated"
    if row.error:
        return "error_other"
    if not row.result_json or not row.result_json.strip():
        return "parse_error"
    try:
        parsed = json_mod.loads(row.result_json)
    except Exception:
        return "parse_error"
    if not isinstance(parsed, dict):
        return "parse_error"
    # Check for non-dict entries in array fields
    for key in ("items", "comparisons", "dimensions", "flagged_comments"):
        arr = parsed.get(key)
        if arr is None:
            continue
        if not isinstance(arr, list):
            return "bad_items"
        if any(not isinstance(v, dict) for v in arr):
            return "bad_items"
    return "ok"


@router.get("/meta-analysis/repair-scan")
def repair_scan(run_id: int = Query(...)):
    """Scan a run for malformed result rows and return counts by category."""
    from ...db.models import ThreadAnalysisResult
    session = get_session()
    rows = session.query(ThreadAnalysisResult).filter_by(analysis_run_id=run_id).all()
    counts = {"ok": 0, "parse_error": 0, "bad_items": 0, "error_truncated": 0, "error_other": 0}
    sample_issues = []
    for r in rows:
        cat = _classify_result_row(r)
        counts[cat] += 1
        if cat != "ok" and len(sample_issues) < 20:
            snippet = (r.result_json or "")[:200] if cat in ("parse_error", "bad_items") else (r.error or "")[:200]
            sample_issues.append({
                "id": r.id,
                "category": cat,
                "spec_id": r.analysis_spec_id,
                "source_url": (r.source_url or "")[:100],
                "snippet": snippet,
            })
    session.close()
    total_bad = counts["parse_error"] + counts["bad_items"] + counts["error_truncated"] + counts["error_other"]
    return {"total": sum(counts.values()), "ok": counts["ok"], "issues": total_bad, "breakdown": counts, "samples": sample_issues}


@router.post("/meta-analysis/repair-fix")
def repair_fix(req: RepairFixRequest):
    """Attempt to repair malformed result rows.

    Phase 1 — Programmatic: strip non-dict items, fix None arrays.
    Phase 2 — LLM: send truly broken JSON to an LLM for repair.
    Returns counts of what was fixed vs what remains broken.
    """
    from ...db.models import ThreadAnalysisResult
    from ...llm.gpt_tools import get_client, run_gpt, parse_json_string

    model_map = _get_model_map()
    api_cfg = model_map.get(req.model)
    if not api_cfg:
        raise HTTPException(400, f"Unknown model: {req.model}. Available: {list(model_map.keys())}")

    session = get_session()
    rows = session.query(ThreadAnalysisResult).filter_by(analysis_run_id=req.run_id).all()

    stats = {"total_scanned": len(rows), "already_ok": 0, "fixed_programmatic": 0, "fixed_llm": 0, "unfixable": 0}
    unfixable_details = []

    # Phase 1: Programmatic fixes
    llm_candidates = []  # (row, raw_text) for Phase 2
    for r in rows:
        cat = _classify_result_row(r)
        if cat == "ok":
            stats["already_ok"] += 1
            continue
        if cat in ("error_other",):
            # Non-truncation errors — nothing to fix
            stats["unfixable"] += 1
            unfixable_details.append({"id": r.id, "spec_id": r.analysis_spec_id, "reason": r.error[:200] if r.error else "unknown error"})
            continue

        raw = r.result_json or ""

        # Try programmatic repair first
        if cat == "bad_items":
            try:
                parsed = json_mod.loads(raw)
                if isinstance(parsed, dict):
                    changed = False
                    for key in ("items", "comparisons", "dimensions", "flagged_comments"):
                        arr = parsed.get(key)
                        if arr is None:
                            parsed[key] = []
                            changed = True
                        elif isinstance(arr, list):
                            cleaned = [v for v in arr if isinstance(v, dict)]
                            if len(cleaned) != len(arr):
                                parsed[key] = cleaned
                                changed = True
                    if changed:
                        r.result_json = json_mod.dumps(parsed, ensure_ascii=False)
                        r.error = ""
                        stats["fixed_programmatic"] += 1
                        continue
            except Exception:
                pass
            # Programmatic fix failed; fall through to LLM
            llm_candidates.append((r, raw))
            continue

        if cat == "error_truncated":
            # The raw response was already replaced with a structured error payload; check if there's partial content
            raw = r.result_json or ""
            try:
                payload = json_mod.loads(raw) if raw.strip() else {}
                if isinstance(payload, dict) and payload.get("finish_reason") == "length":
                    partial = payload.get("partial_content", "")
                    if partial:
                        raw = partial
            except Exception:
                pass
            llm_candidates.append((r, raw))
            continue

        if cat == "parse_error":
            # Try simple JSON extraction (markdown fences, etc.)
            if raw.strip():
                try:
                    # Try stripping markdown fences
                    cleaned = raw.strip()
                    if cleaned.startswith("```"):
                        cleaned = cleaned.split("\n", 1)[-1]
                    if cleaned.endswith("```"):
                        cleaned = cleaned.rsplit("```", 1)[0]
                    parsed = json_mod.loads(cleaned)
                    if isinstance(parsed, dict):
                        r.result_json = json_mod.dumps(parsed, ensure_ascii=False)
                        r.error = ""
                        stats["fixed_programmatic"] += 1
                        continue
                except Exception:
                    pass
            llm_candidates.append((r, raw))
            continue

    # Phase 2: LLM-assisted repair
    if llm_candidates:
        client = get_client(api_cfg)
        model_name = api_cfg["deployment"]

        for r, raw_text in llm_candidates:
            if not raw_text or not raw_text.strip():
                stats["unfixable"] += 1
                unfixable_details.append({"id": r.id, "spec_id": r.analysis_spec_id, "reason": "empty content"})
                continue
            # Truncate to avoid sending enormous payloads
            truncated_raw = raw_text[:8000]
            try:
                fixed = run_gpt(client, model_name, [
                    {"role": "system", "content": (
                        "You are a JSON repair tool. The user will provide a malformed or truncated JSON string "
                        "that was supposed to be a valid JSON object with analysis results. "
                        "Repair it into valid JSON. If the JSON was truncated mid-way, close all open brackets/braces "
                        "and preserve as much data as possible. Return ONLY the repaired JSON object."
                    )},
                    {"role": "user", "content": truncated_raw},
                ], response_type="json", max_tokens=8000)
                if fixed:
                    parsed = json_mod.loads(fixed) if isinstance(fixed, str) else fixed
                    if isinstance(parsed, dict):
                        # Sanitise arrays
                        for key in ("items", "comparisons", "dimensions", "flagged_comments"):
                            arr = parsed.get(key)
                            if arr is None:
                                parsed[key] = []
                            elif isinstance(arr, list):
                                parsed[key] = [v for v in arr if isinstance(v, dict)]
                        r.result_json = json_mod.dumps(parsed, ensure_ascii=False)
                        r.error = ""
                        stats["fixed_llm"] += 1
                        continue
            except Exception as e:
                logger.warning(f"LLM repair failed for row {r.id}: {e}")

            stats["unfixable"] += 1
            unfixable_details.append({"id": r.id, "spec_id": r.analysis_spec_id, "reason": "LLM repair failed"})

    session.commit()
    session.close()

    return {
        "stats": stats,
        "unfixable": unfixable_details[:50],
    }


# --- Result JSON templates per analysis type ---
_RESULT_TEMPLATES = {
    "identification": '{\n  "items": [\n    {\n      "source_type": "thread",\n      "comment_id": "",\n      "author": "",\n      "entities": [{"name": "", "type": "company", "mentions": 1, "confidence": 1.0}],\n      "topics": [],\n      "entity_topics": {}\n    }\n  ]\n}',
    "sentiment": '{\n  "items": [\n    {\n      "source_type": "thread",\n      "comment_id": "",\n      "author": "",\n      "label": "neutral",\n      "score": 0.0,\n      "emotions": [],\n      "tags": [],\n      "summary": ""\n    }\n  ]\n}',
    "entity_sentiment": '{\n  "items": [\n    {\n      "source_type": "thread",\n      "comment_id": "",\n      "author": "",\n      "entity": "",\n      "sentiment": "neutral",\n      "score": 0.0,\n      "context": "",\n      "tags": []\n    }\n  ]\n}',
    "pairwise_comparison": '{\n  "comparisons": [\n    {\n      "source_type": "thread",\n      "comment_id": "",\n      "author": "",\n      "entity_a": "",\n      "entity_b": "",\n      "topics": [],\n      "winner": "",\n      "evidence": "",\n      "score_delta": 0.0\n    }\n  ]\n}',
    "dimension": '{\n  "dimensions": [\n    {\n      "source_type": "thread",\n      "comment_id": "",\n      "author": "",\n      "name": "",\n      "question": "",\n      "evidence": "",\n      "entity_scores": {},\n      "tags": []\n    }\n  ]\n}',
    "topic_tagging": '{\n  "items": [\n    {\n      "source_type": "thread",\n      "author": "",\n      "entity": "",\n      "tag": "",\n      "confidence": 1.0,\n      "evidence": ""\n    }\n  ],\n  "flagged_comments": []\n}',
}


@router.get("/meta-analysis/repair-row/{row_id}")
def repair_get_row(row_id: int):
    """Get a single ThreadAnalysisResult row for manual editing."""
    from ...db.models import ThreadAnalysisResult
    session = get_session()
    try:
        row = session.query(ThreadAnalysisResult).get(row_id)
        if not row:
            raise HTTPException(status_code=404, detail="Row not found")
        template = _RESULT_TEMPLATES.get(row.analysis_type, '{"items": []}')
        return {
            "id": row.id,
            "analysis_type": row.analysis_type,
            "analysis_spec_id": row.analysis_spec_id,
            "source_url": row.source_url or "",
            "error": row.error or "",
            "result_json": row.result_json or "",
            "template": template,
        }
    finally:
        session.close()


class ManualFixRequest(BaseModel):
    row_id: int
    result_json: str


@router.post("/meta-analysis/repair-manual")
def repair_manual(req: ManualFixRequest):
    """Save a manually edited result_json for a ThreadAnalysisResult row."""
    from ...db.models import ThreadAnalysisResult
    # Validate JSON
    try:
        parsed = json_mod.loads(req.result_json)
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Invalid JSON: {e}")
    if not isinstance(parsed, dict):
        raise HTTPException(status_code=400, detail="result_json must be a JSON object")

    session = get_session()
    try:
        row = session.query(ThreadAnalysisResult).get(req.row_id)
        if not row:
            raise HTTPException(status_code=404, detail="Row not found")
        row.result_json = json_mod.dumps(parsed, ensure_ascii=False)
        row.error = ""  # Clear error since user manually fixed it
        session.commit()
        return {"id": row.id, "status": "saved", "category": _classify_result_row(row)}
    except HTTPException:
        raise
    except Exception as e:
        session.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        session.close()


# ==================================================================
#  Semantic Sentiment Map — ada embeddings + UMAP 3D
# ==================================================================

class BuildEmbeddingsRequest(BaseModel):
    project_id: int
    run_id: int
    min_abs_score: float = 0.5
    include_comments: bool = True
    max_items: int = 5000  # cap to avoid excessive API cost


class BuildUmapRequest(BaseModel):
    run_id: int
    method: str = "pca"          # "pca" or "tsne"
    perplexity: float = 30.0     # t-SNE perplexity (ignored for PCA)


def _semantic_map_dir(run_id: int) -> Path:
    d = DATA_DIR / "logs" / "meta_analysis" / str(run_id) / "semantic_map"
    d.mkdir(parents=True, exist_ok=True)
    return d


@router.post("/semantic-map/build-embeddings")
def build_semantic_map_embeddings(req: BuildEmbeddingsRequest):
    """Extract high-sentiment entity_sentiment items and generate ada embeddings.

    Persists items metadata + embedding vectors to disk.
    """
    import re
    import numpy as np
    from ...db.models import ThreadAnalysisResult, Project

    session = get_session()
    try:
        project = session.query(Project).get(req.project_id)
        if not project:
            raise HTTPException(404, "Project not found")

        rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=req.run_id, analysis_type="entity_sentiment"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()

        def _extract_subreddit(url):
            m = re.search(r'reddit\.com/r/([^/]+)', url or '')
            return m.group(1) if m else ''

        # Also grab topic tags per source_url
        tt_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=req.run_id, analysis_type="topic_tagging"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()
        url_topics = {}
        for row in tt_rows:
            try:
                result = json_mod.loads(row.result_json) if row.result_json else {}
            except Exception:
                continue
            topics = set()
            for it in (result.get("items") or []):
                tag = it.get("consolidated_tag") or it.get("tag", "")
                if tag:
                    topics.add(tag)
            if topics:
                url_topics[row.source_url] = sorted(topics)

        # Extract items with high absolute sentiment
        items = []
        for row in rows:
            try:
                result = json_mod.loads(row.result_json) if row.result_json else {}
            except Exception:
                continue
            subreddit = _extract_subreddit(row.source_url)
            topics = url_topics.get(row.source_url, [])
            for it in (result.get("items") or []):
                if not isinstance(it, dict):
                    continue
                score = it.get("score")
                if score is None or abs(score) < req.min_abs_score:
                    continue
                source_type = it.get("source_type", "thread")
                if not req.include_comments and source_type == "comment":
                    continue
                entity = it.get("entity", "")
                context = (it.get("context") or "")[:500]
                if not entity or not context:
                    continue
                items.append({
                    "entity": entity,
                    "score": round(score, 3),
                    "sentiment": it.get("sentiment", ""),
                    "context": context,
                    "source_type": source_type,
                    "tags": it.get("tags", []),
                    "subreddit": subreddit,
                    "topics": topics,
                    "source_url": row.source_url or "",
                })

        if not items:
            return {"items": 0, "message": "No items found above threshold"}

        # Cap items if too many (random sample)
        import random
        if len(items) > req.max_items:
            items = random.sample(items, req.max_items)

        # Generate embeddings in batches
        from ...llm.ada_embeddings import get_embedding_list
        texts = [it["context"] for it in items]
        BATCH_SIZE = 100
        all_embeddings = []
        for i in range(0, len(texts), BATCH_SIZE):
            batch = texts[i:i + BATCH_SIZE]
            embs = get_embedding_list(batch)
            all_embeddings.extend(embs)

        # Save to disk
        out_dir = _semantic_map_dir(req.run_id)

        # Save metadata (items without embeddings)
        meta_path = out_dir / "items.json"
        meta_path.write_text(json_mod.dumps(items, ensure_ascii=False), encoding="utf-8")

        # Save embeddings as numpy
        emb_array = np.array(all_embeddings, dtype=np.float32)
        np.save(str(out_dir / "embeddings.npy"), emb_array)

        return {
            "items": len(items),
            "embedding_dim": emb_array.shape[1],
            "saved_to": str(out_dir),
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(500, f"Embedding build failed: {e}")
    finally:
        session.close()


@router.post("/semantic-map/build-umap")
def build_semantic_map_umap(req: BuildUmapRequest):
    """Run PCA or t-SNE 3D projection on previously generated embeddings."""
    import numpy as np

    method = req.method.lower()
    if method not in ("pca", "tsne"):
        raise HTTPException(400, "method must be 'pca' or 'tsne'")

    out_dir = _semantic_map_dir(req.run_id)
    emb_path = out_dir / "embeddings.npy"
    if not emb_path.exists():
        raise HTTPException(400, "Embeddings not found. Run build-embeddings first.")

    embeddings = np.load(str(emb_path))
    n_items = embeddings.shape[0]

    extra_info = {}

    if method == "tsne":
        from sklearn.manifold import TSNE
        perp = min(req.perplexity, max(1, n_items - 1))
        n_components = min(3, n_items)
        tsne = TSNE(n_components=n_components, perplexity=perp, random_state=42,
                     init="pca", learning_rate="auto")
        coords_3d = tsne.fit_transform(embeddings)
        if n_components < 3:
            pad = np.zeros((n_items, 3 - n_components), dtype=np.float32)
            coords_3d = np.hstack([coords_3d, pad])
        extra_info["perplexity"] = perp
        extra_info["kl_divergence"] = round(float(tsne.kl_divergence_), 4)
    else:
        from sklearn.decomposition import PCA
        n_components = min(3, n_items, embeddings.shape[1])
        pca = PCA(n_components=n_components, random_state=42)
        coords_3d = pca.fit_transform(embeddings)
        if n_components < 3:
            pad = np.zeros((n_items, 3 - n_components), dtype=np.float32)
            coords_3d = np.hstack([coords_3d, pad])
        extra_info["explained_variance"] = [round(float(v), 4) for v in pca.explained_variance_ratio_]

    # Save coordinates (keep filename for backward compat)
    np.save(str(out_dir / "umap_3d.npy"), coords_3d.astype(np.float32))
    # Persist which method was used so frontend can display it
    (out_dir / "projection_method.txt").write_text(method, encoding="utf-8")

    return {
        "items": n_items,
        "shape": list(coords_3d.shape),
        "method": method,
        **extra_info,
    }


@router.get("/semantic-map/status")
def semantic_map_status(run_id: int = Query(...)):
    """Check whether embeddings and UMAP have been built for a run."""
    out_dir = _semantic_map_dir(run_id)
    has_embeddings = (out_dir / "embeddings.npy").exists()
    has_umap = (out_dir / "umap_3d.npy").exists()
    has_items = (out_dir / "items.json").exists()

    n_items = 0
    if has_items:
        try:
            items = json_mod.loads((out_dir / "items.json").read_text(encoding="utf-8"))
            n_items = len(items)
        except Exception:
            pass

    return {
        "has_embeddings": has_embeddings,
        "has_umap": has_umap,
        "n_items": n_items,
        "projection_method": (out_dir / "projection_method.txt").read_text(encoding="utf-8").strip() if (out_dir / "projection_method.txt").exists() else "pca",
    }


@router.get("/semantic-map/data")
def semantic_map_data(
    run_id: int = Query(...),
    sample: int = Query(2000, description="Max points to return for plotting"),
):
    """Return UMAP 3D coordinates + metadata for the scatter plot.

    If more points exist than `sample`, a random sample is returned.
    """
    import numpy as np
    import random

    out_dir = _semantic_map_dir(run_id)
    items_path = out_dir / "items.json"
    umap_path = out_dir / "umap_3d.npy"

    if not items_path.exists() or not umap_path.exists():
        return {"points": [], "filters": {}}

    items = json_mod.loads(items_path.read_text(encoding="utf-8"))
    coords = np.load(str(umap_path))

    if len(items) != coords.shape[0]:
        raise HTTPException(500, "Item count / UMAP coord mismatch")

    # Build indices (deterministic seed so /clusters labels align)
    indices = list(range(len(items)))
    if len(indices) > sample:
        random.seed(42)
        indices = sorted(random.sample(indices, sample))

    points = []
    entities = set()
    subreddits = set()
    all_topics = set()
    all_tags = set()

    for i in indices:
        it = items[i]
        c = coords[i]
        entities.add(it["entity"])
        if it.get("subreddit"):
            subreddits.add(it["subreddit"])
        for t in it.get("topics", []):
            all_topics.add(t)
        for tag in it.get("tags", []):
            all_tags.add(tag)
        points.append({
            "x": round(float(c[0]), 4),
            "y": round(float(c[1]), 4),
            "z": round(float(c[2]), 4),
            "entity": it["entity"],
            "score": it["score"],
            "sentiment": it.get("sentiment", ""),
            "context": it["context"],
            "source_type": it.get("source_type", ""),
            "subreddit": it.get("subreddit", ""),
            "topics": it.get("topics", []),
            "tags": it.get("tags", []),
            "source_url": it.get("source_url", ""),
        })

    return {
        "points": points,
        "total_items": len(items),
        "sampled": len(points),
        "filters": {
            "entities": sorted(entities),
            "subreddits": sorted(subreddits),
            "topics": sorted(all_topics),
            "tags": sorted(all_tags),
        },
    }


# ---------- Semantic Map — Cluster analysis ----------

@router.get("/semantic-map/clusters")
def semantic_map_clusters(
    run_id: int = Query(...),
    method: str = Query("dbscan", description="dbscan or kmeans"),
    eps: float = Query(0, description="DBSCAN eps (0 = auto)"),
    min_samples: int = Query(5, description="DBSCAN min_samples"),
    k: int = Query(8, description="KMeans k"),
    sample: int = Query(2000, description="Max points to cluster"),
):
    """Run DBSCAN or KMeans on the projected 3D coordinates.

    Returns cluster assignments plus per-cluster summaries (entities, avg score, topics).
    """
    import numpy as np
    import random

    out_dir = _semantic_map_dir(run_id)
    items_path = out_dir / "items.json"
    umap_path = out_dir / "umap_3d.npy"

    if not items_path.exists() or not umap_path.exists():
        raise HTTPException(400, "Semantic map not built. Run build-embeddings + build-umap first.")

    items = json_mod.loads(items_path.read_text(encoding="utf-8"))
    coords = np.load(str(umap_path))

    # Sample if needed (same deterministic approach as /data)
    indices = list(range(len(items)))
    if len(indices) > sample:
        random.seed(42)
        indices = sorted(random.sample(indices, sample))
    sub_coords = coords[indices]
    sub_items = [items[i] for i in indices]

    if method == "kmeans":
        from sklearn.cluster import KMeans
        km = KMeans(n_clusters=min(k, len(sub_items)), random_state=42, n_init=10)
        labels = km.fit_predict(sub_coords)
    else:
        from sklearn.cluster import DBSCAN
        if eps <= 0:
            # Auto-eps: use the median nearest-neighbor distance
            from sklearn.neighbors import NearestNeighbors
            nn = NearestNeighbors(n_neighbors=min(min_samples, len(sub_coords)))
            nn.fit(sub_coords)
            dists, _ = nn.kneighbors(sub_coords)
            eps = float(np.median(dists[:, -1])) * 1.2
        db = DBSCAN(eps=eps, min_samples=min_samples)
        labels = db.fit_predict(sub_coords)

    # Build per-cluster summaries
    from collections import Counter, defaultdict
    cluster_data = defaultdict(lambda: {
        "scores": [], "entities": Counter(), "topics": Counter(),
        "sentiments": Counter(), "point_indices": [], "contexts": [],
    })
    for idx, label in enumerate(labels):
        cl = int(label)
        it = sub_items[idx]
        cd = cluster_data[cl]
        cd["scores"].append(it["score"])
        cd["entities"][it["entity"]] += 1
        cd["sentiments"][it.get("sentiment", "unknown")] += 1
        for t in it.get("topics", []):
            cd["topics"][t] += 1
        cd["point_indices"].append(idx)
        if len(cd["contexts"]) < 5:
            cd["contexts"].append(it["context"][:200])

    clusters = []
    for cl_id in sorted(cluster_data.keys()):
        cd = cluster_data[cl_id]
        n = len(cd["scores"])
        avg = round(sum(cd["scores"]) / n, 3) if n else 0
        top_entities = cd["entities"].most_common(10)
        top_topics = cd["topics"].most_common(10)
        clusters.append({
            "id": cl_id,
            "label": "Noise" if cl_id == -1 else f"Cluster {cl_id + 1}",
            "size": n,
            "avg_score": avg,
            "sentiment_distribution": dict(cd["sentiments"]),
            "top_entities": [{"name": e, "count": c} for e, c in top_entities],
            "top_topics": [{"name": t, "count": c} for t, c in top_topics],
            "sample_contexts": cd["contexts"],
            "point_indices": cd["point_indices"],
        })

    point_labels = [int(l) for l in labels]

    return {
        "method": method,
        "eps": round(eps, 4) if method == "dbscan" else None,
        "k": k if method == "kmeans" else None,
        "n_clusters": len([c for c in clusters if c["id"] != -1]),
        "n_noise": len(cluster_data.get(-1, {}).get("scores", [])),
        "clusters": clusters,
        "point_labels": point_labels,
    }
