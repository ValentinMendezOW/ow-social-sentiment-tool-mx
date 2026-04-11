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


def _manifest_overlay(job_dict: dict, manifest: dict) -> dict:
    """Overlay manifest data onto a job dict for more accurate real-time status."""
    if not manifest:
        return job_dict
    # Manifest is the source of truth for progress during active phases
    m_status = manifest.get("status", "")
    m_phase = manifest.get("phase", "")
    db_status = job_dict.get("status", "")
    db_phase = job_dict.get("phase", "")

    def _parse_preview_progress(value: str) -> tuple[int, int]:
        if not value or "/" not in value:
            return (0, 0)
        try:
            a, b = value.split("/", 1)
            return (int(a.strip()), int(b.strip()))
        except Exception:
            return (0, 0)

    # If manifest shows more progress than DB, use manifest values
    phase_order = {"discover": 0, "preview": 1, "filter": 2, "review": 3, "scrape": 4, "done": 5}
    phase_ahead = phase_order.get(m_phase, -1) > phase_order.get(db_phase, -1)
    progress_ahead = (
        manifest.get("total_previewed", 0) > job_dict.get("total_fetched", 0)
        or manifest.get("total_relevant", 0) > job_dict.get("total_relevant", 0)
        or manifest.get("total_scraped", 0) > job_dict.get("total_scraped", 0)
    )

    preview_done, preview_total = _parse_preview_progress(manifest.get("preview_progress", ""))
    if preview_total <= 0:
        preview_total = manifest.get("total_discovered", 0) or 0
        preview_done = manifest.get("total_previewed", 0) or 0
    preview_in_progress = m_phase == "preview" and preview_total > 0 and preview_done < preview_total
    preview_completed = m_phase == "preview" and preview_total > 0 and preview_done >= preview_total

    should_use_manifest = (
        phase_ahead
        or progress_ahead
        or db_status == "pending"
        or (db_status == "failed" and (preview_in_progress or m_status in {"previewing", "previewed"}))
    )

    if should_use_manifest:
        effective_phase = m_phase
        effective_status = m_status

        # Detached preview may update progress while status lags.
        if preview_in_progress and m_status in {"", "pending", "discovered", "failed"}:
            effective_status = "previewing"
        if preview_completed and m_status in {"", "pending", "discovered", "previewing"}:
            effective_status = "previewed"
            effective_phase = "filter"

        if effective_status:
            job_dict["status"] = effective_status
        if effective_phase:
            job_dict["phase"] = effective_phase

    job_dict["total_discovered"] = max(job_dict.get("total_discovered", 0), manifest.get("total_discovered", 0))
    job_dict["total_fetched"] = max(job_dict.get("total_fetched", 0), manifest.get("total_previewed", 0))
    job_dict["total_relevant"] = max(job_dict.get("total_relevant", 0), manifest.get("total_relevant", 0))
    job_dict["total_scraped"] = max(job_dict.get("total_scraped", 0), manifest.get("total_scraped", 0))
    # Discovery progress
    job_dict["sources_completed"] = manifest.get("sources_completed", 0)
    total_sources = len(manifest.get("sources", []))
    job_dict["total_sources"] = total_sources
    job_dict["discover_progress"] = f"{manifest.get('sources_completed', 0)}/{total_sources}" if total_sources else ""
    if manifest.get("error") and not job_dict.get("error_message"):
        job_dict["error_message"] = manifest["error"]
    return job_dict


def _reconcile_manifest_from_files(job_id: str, project_id: int | None, manifest: dict | None) -> tuple[dict, bool]:
    """Recompute progress counters from staging files; useful for detached runs."""
    out = dict(manifest or {})
    changed = False
    sdir = staging_path(job_id, project_id)
    discovered_file = sdir / "discovered.jsonl"
    filtered_file = sdir / "filtered.jsonl"
    scraped_urls_file = sdir / "scraped_urls.jsonl"

    discovered_items = read_jsonl(discovered_file) if discovered_file.exists() else []
    filtered_items = read_jsonl(filtered_file) if filtered_file.exists() else []
    scraped_items = read_jsonl(scraped_urls_file) if scraped_urls_file.exists() else []

    total_discovered = len(discovered_items)
    total_previewed = sum(1 for it in discovered_items if it.get("preview_fetched"))
    total_relevant = len(filtered_items)
    total_scraped = len(scraped_items)

    for key, val in (
        ("total_discovered", total_discovered),
        ("total_previewed", total_previewed),
        ("total_relevant", total_relevant),
        ("total_scraped", total_scraped),
    ):
        if val > int(out.get(key, 0) or 0):
            out[key] = val
            changed = True

    if total_discovered > 0:
        progress = f"{total_previewed}/{total_discovered}"
        if out.get("preview_progress") != progress:
            out["preview_progress"] = progress
            changed = True

    # If discovered file is actively changing, treat preview as running.
    recently_updated = False
    if discovered_file.exists():
        try:
            age_secs = datetime.now(timezone.utc).timestamp() - discovered_file.stat().st_mtime
            recently_updated = age_secs < 180
        except Exception:
            recently_updated = False

    if total_discovered > 0 and total_previewed < total_discovered:
        if (out.get("phase") in {"", "discover"}) and total_previewed > 0:
            out["phase"] = "preview"
            changed = True
        if recently_updated and out.get("phase") == "preview" and out.get("status") in {"", "pending", "discovered", "failed"}:
            out["status"] = "previewing"
            changed = True
    elif total_discovered > 0 and total_previewed >= total_discovered:
        if out.get("phase") == "preview" and out.get("status") in {"", "pending", "discovered", "previewing"}:
            out["status"] = "previewed"
            out["phase"] = "filter"
            changed = True

    if changed:
        out["updated_at"] = datetime.now(timezone.utc).isoformat()

    return out, changed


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
            source_subtype=j.source_subtype, status=j.status, phase=j.phase,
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
    background_tasks.add_task(_run_discover, job_id, data.source_type, data.config, data.project_id)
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
                "has_consolidated_tags": bool(getattr(r, 'has_consolidated_tags', 0)),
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
            "has_consolidated_tags": bool(getattr(r, 'has_consolidated_tags', 0)),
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
    "preview":  ("discovered", "preview", {"discovered.jsonl"}),
    "filter":   ("previewed", "filter", {"discovered.jsonl", "scraped_urls.jsonl"}),
    "review":   ("filtered", "review", {"discovered.jsonl", "scraped_urls.jsonl", "filtered.jsonl"}),
    "scrape":   ("approved", "scrape", {"discovered.jsonl", "scraped_urls.jsonl", "filtered.jsonl"}),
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
    if sdir.exists():
        for f in sdir.iterdir():
            if f.name != "manifest.json" and f.name not in keep_files:
                f.unlink(missing_ok=True)

    # When rewinding to preview, back up enriched discovered.jsonl and strip
    # fetch fields so every item gets re-fetched from scratch.
    backup_count = 0
    if target_phase == "preview" and sdir.exists():
        disc_path = sdir / "discovered.jsonl"
        if disc_path.exists():
            import shutil
            from datetime import datetime
            ts = datetime.now().strftime("%Y%m%d_%H%M%S")
            backup = sdir / f"discovered_backup_{ts}.jsonl"
            shutil.copy2(disc_path, backup)
            # Strip preview enrichment fields so items get re-fetched
            _PREVIEW_FIELDS = {
                "preview_fetched", "body", "snippet", "author", "score",
                "source_created_utc", "source_id", "comments",
                "num_comments_fetched", "full_fetched", "comments_complete",
                "top_comments",
            }
            cleaned = []
            with open(disc_path, "r", encoding="utf-8") as fh:
                for line in fh:
                    line = line.strip()
                    if not line:
                        continue
                    item = json_mod.loads(line)
                    for k in _PREVIEW_FIELDS:
                        item.pop(k, None)
                    cleaned.append(item)
            with open(disc_path, "w", encoding="utf-8") as fh:
                for item in cleaned:
                    fh.write(json_mod.dumps(item, ensure_ascii=False) + "\n")
            backup_count = len(cleaned)

    # Update manifest.json so _manifest_overlay doesn't revert the rewind
    manifest = read_manifest(job_id, proj_id)
    if manifest:
        manifest["status"] = new_status
        manifest["phase"] = new_phase
        manifest.pop("error", None)
        if target_phase == "discover":
            manifest["total_discovered"] = 0
            manifest["total_previewed"] = 0
            manifest["total_relevant"] = 0
            manifest["total_scraped"] = 0
            manifest["sources_completed"] = 0
        elif target_phase in ("preview", "filter"):
            manifest["total_relevant"] = 0
            manifest["total_scraped"] = 0
        elif target_phase in ("review", "scrape"):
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
    elif target_phase in ("preview", "filter"):
        job.total_relevant = 0
        job.total_scraped = 0
    elif target_phase in ("review", "scrape"):
        job.total_scraped = 0

    # Also reset total_previewed in manifest when rewinding to preview
    if target_phase == "preview" and manifest:
        manifest["total_previewed"] = 0
        manifest.pop("preview_progress", None)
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
        status="previewed" if parent_manifest.get("phase") not in ("discover",) else "discovered",
        phase="filter" if parent_manifest.get("phase") not in ("discover",) else "preview",
        total_discovered=parent_manifest.get("total_discovered", 0),
    )
    session.add(new_job)
    session.commit()

    # Copy staging files (discovered.jsonl, manifest) — but NOT filtered.jsonl
    parent_staging = staging_path(job_id, proj_id)
    new_staging = staging_path(new_id, proj_id)
    new_staging.mkdir(parents=True, exist_ok=True)

    discovered_src = parent_staging / "discovered.jsonl"
    if discovered_src.exists():
        shutil.copy2(discovered_src, new_staging / "discovered.jsonl")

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
        "total_previewed": parent_manifest.get("total_previewed", 0),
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
    proj_id = job.project_id
    session.close()
    background_tasks.add_task(_run_preview, job_id, proj_id)
    return {"detail": "preview started"}


# -------------------------------------------------------
# Detached fetch — launches run_fetch.py in a new console window
# -------------------------------------------------------
class DetachedFetchRequest(BaseModel):
    fetch_full: bool = False
    fetch_top_n: int = 0
    workers: int = 4
    rate: float = 4.0
    max_comments: int = 10

@router.post("/{job_id}/preview-detached")
def trigger_preview_detached(job_id: str, opts: DetachedFetchRequest = DetachedFetchRequest()):
    """Launch fetch phase in a separate console window that survives tool restarts."""
    import subprocess, sys
    session = get_session()
    job = session.query(ScrapeJob).get(job_id)
    if not job:
        session.close()
        raise HTTPException(status_code=404, detail="Job not found")
    session.close()

    # Build command
    project_root = Path(__file__).resolve().parents[3]  # src/api/routes -> project root
    python = sys.executable
    script = str(project_root / "run_fetch.py")
    cmd = [python, script, job_id,
           "--workers", str(opts.workers),
           "--rate", str(opts.rate),
           "--max-comments", str(opts.max_comments)]
    if opts.fetch_full:
        cmd.append("--full")
    if opts.fetch_top_n > 0:
        cmd.extend(["--top-n", str(opts.fetch_top_n)])

    # Launch in new console window (Windows: CREATE_NEW_CONSOLE)
    creation_flags = 0
    if sys.platform == "win32":
        creation_flags = subprocess.CREATE_NEW_CONSOLE
    subprocess.Popen(cmd, cwd=str(project_root), creationflags=creation_flags)

    return {"detail": f"Detached fetch launched in new console (job {job_id})"}


# -------------------------------------------------------
# Ingest previewed data into RawPost table for analysis
# -------------------------------------------------------
@router.post("/{job_id}/ingest-preview")
def ingest_preview(job_id: str):
    """Ingest fetched/previewed items from discovered.jsonl into the RawPost
    table so analysis can run on them before the full scrape phase.
    Posts are created with scrape_status='partial'. Already-ingested URLs
    are skipped (idempotent)."""
    from ...db.models import RawPost
    from datetime import datetime as dt, timezone as tz

    proj_id = _job_project_id(job_id)
    discovered_file = staging_path(job_id, proj_id) / "discovered.jsonl"
    items = read_jsonl(discovered_file)
    fetched = [it for it in items if it.get("preview_fetched")]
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
    proj_id = _job_project_id(job_id)
    discovered = read_jsonl(staging_path(job_id, proj_id) / "discovered.jsonl")
    filtered = read_jsonl(staging_path(job_id, proj_id) / "filtered.jsonl")

    # Build URL -> filter result map
    filter_map = {r["url"]: r for r in filtered}

    items = []
    for d in discovered:
        f = filter_map.get(d["url"], {})
        # Derive top_comments from structured comments, fall back to legacy field
        comments_list = d.get("comments", [])
        top_comments = [c.get("body", "") for c in comments_list[:20] if c.get("body")] if comments_list else d.get("top_comments", [])
        items.append(ReviewItem(
            url=d["url"],
            title=d.get("title", ""),
            snippet=d.get("snippet", ""),
            body=d.get("body", ""),
            top_comments=top_comments,
            relevant=f.get("relevant", False),
            relevance_score=f.get("relevance_score", 0.0),
            reason=f.get("reason", ""),
            user_override=f.get("user_override"),
        ))
    return items


@router.post("/{job_id}/approve")
def approve_items(job_id: str, data: ApproveRequest):
    """Apply user overrides to filtered items and proceed to scrape phase."""
    proj_id = _job_project_id(job_id)
    filtered_file = staging_path(job_id, proj_id) / "filtered.jsonl"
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
    proj_id = job.project_id
    session.close()
    background_tasks.add_task(_run_scrape, job_id, proj_id)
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


class PipelineRunRequest(BaseModel):
    project_id: int
    run_name: str = ""
    use_preview: bool = False  # Use fetched preview data instead of scraped DB posts
    tag_filter: list[int] = []  # TagDefinition IDs — only analyze threads matching ALL these tags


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

    background_tasks.add_task(_run_modular_pipeline, data.project_id, run_id, data.use_preview, data.tag_filter)
    return {"detail": "pipeline started", "run_id": run_id, "run_name": run_name}


class CombinedRunRequest(BaseModel):
    project_id: int
    run_name: str = ""
    classic_steps: list[str] = Field(default_factory=lambda: ["sentiment", "keywords", "topics", "summarize"])
    use_llm_topics: bool = False
    use_preview: bool = False
    tag_filter: list[int] = []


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
        data.use_preview, data.tag_filter,
        has_pipeline, has_classic,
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


def _extract_meta(analysis_type: str, result: dict,
                  sentiments: list, entities_seen: dict,
                  topics_seen: dict, dimension_agg: dict):
    """Extract meta-analysis data from a single result dict."""
    if analysis_type == "sentiment":
        # New schema: items array with source_type
        items = result.get("items") or []
        if items:
            for it in items:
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
                for e in (it.get("entities") or []):
                    name = e.get("name", "")
                    if name:
                        d = entities_seen.setdefault(name, {"count": 0, "total_score": 0})
                        d["count"] += e.get("mentions", 1)
                for t in (it.get("topics") or []):
                    if t:
                        topics_seen[t] = topics_seen.get(t, 0) + 1
        else:
            # Backward compat: old schema
            for elist_key in ("thread_entities", "post_entities"):
                for e in (result.get(elist_key) or []):
                    name = e.get("name", "")
                    if name:
                        d = entities_seen.setdefault(name, {"count": 0, "total_score": 0})
                        d["count"] += e.get("mentions", 1)
    elif analysis_type == "entity_sentiment":
        items = result.get("items") or []
        if items:
            for it in items:
                name = it.get("entity", "")
                if name:
                    d = entities_seen.setdefault(name, {"count": 0, "total_score": 0})
                    d["count"] += 1
                    d["total_score"] += it.get("score", 0)
        else:
            # Backward compat: old schema
            for elist_key in ("thread_entity_sentiments", "post_entity_sentiments"):
                for e in (result.get(elist_key) or []):
                    name = e.get("entity", "")
                    if name:
                        d = entities_seen.setdefault(name, {"count": 0, "total_score": 0})
                        d["count"] += 1
                        d["total_score"] += e.get("score", 0)
    elif analysis_type == "topic_tagging":
        items = result.get("items") or []
        if items:
            for it in items:
                tag = it.get("tag", "")
                if tag:
                    topics_seen[tag] = topics_seen.get(tag, 0) + 1
            # Also count topics referenced by flagged comments
            for fc in (result.get("flagged_comments") or []):
                for tag in (fc.get("topics") or []):
                    if tag:
                        topics_seen[tag] = topics_seen.get(tag, 0) + 1
        else:
            # Backward compat: old schema
            for tlist_key in ("thread_topics", "post_topics"):
                for t in (result.get(tlist_key) or []):
                    tag = t.get("tag", "")
                    if tag:
                        topics_seen[tag] = topics_seen.get(tag, 0) + 1
    elif analysis_type == "dimension":
        for dim in (result.get("dimensions") or []):
            name = dim.get("name", "")
            if name and dim.get("score") is not None:
                dimension_agg.setdefault(name, []).append(dim["score"])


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
    proj_id = _job_project_id(job_id)
    base = staging_path(job_id, proj_id)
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
        # Derive top_comments from structured comments, fall back to legacy field
        comments_list = it.get("comments", [])
        top_comments = [c.get("body", "") for c in comments_list[:20] if c.get("body")] if comments_list else it.get("top_comments", [])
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
            "preview_fetched": it.get("preview_fetched", False),
            "full_fetched": it.get("full_fetched", False),
            "comments_complete": it.get("comments_complete", False),
            "num_comments_fetched": it.get("num_comments_fetched", 0),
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
                max_pages=config.get("max_pages", 5),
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


def _run_preview(job_id: str, project_id: int = None):
    """Background task: fetch first page of each thread."""
    from ...scraping.base import get_cancel_event, clear_cancel_event, CancelledError
    jlog = _get_job_logger(job_id, project_id)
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
        previewed = scraper.preview_threads(job_id=job_id, max_comments=config.get("max_comments", 10),
                                            project_id=project_id,
                                            fetch_top_n=config.get("fetch_top_n", 0),
                                            fetch_full=config.get("fetch_full", False))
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
    jlog = _get_job_logger(job_id, project_id)
    jlog.info("Starting LLM filter phase...")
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


def _run_scrape(job_id: str, project_id: int = None):
    """Background task: scrape full content of approved threads."""
    from ...scraping.base import get_cancel_event, clear_cancel_event, CancelledError
    jlog = _get_job_logger(job_id, project_id)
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
        scraped = scraper.scrape_full(job_id=job_id, project_id=project_id)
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
    jlog = _get_job_logger(job_id, project_id)
    jlog.info("Starting full pipeline (discover → fetch → filter → scrape)...")

    _run_discover(job_id, source_type, config, project_id)
    manifest = read_manifest(job_id, project_id)
    if manifest and manifest.get("status") == "error":
        return

    _run_preview(job_id, project_id)
    manifest = read_manifest(job_id, project_id)
    if manifest and manifest.get("status") == "error":
        return

    _run_filter(job_id, project_id)
    manifest = read_manifest(job_id, project_id)
    if manifest and manifest.get("status") == "error":
        return

    _run_scrape(job_id, project_id)
    jlog.info("Full pipeline complete.")


def _run_analysis(project_id: int, steps: list[str], run_id: int = None, use_llm_topics: bool = True, skip_run_update: bool = False):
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
        if not run_id or skip_run_update:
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


def _run_combined_analysis(
    project_id: int, run_id: int,
    classic_steps: list[str], use_llm_topics: bool,
    use_preview: bool, tag_filter: list[int],
    has_pipeline: bool, has_classic: bool,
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
            if status == "done":
                ar.completed_at = datetime.now(timezone.utc)
            s.commit()
        s.close()

    _update_combined_run("running")

    try:
        # Phase 1: modular pipeline (skip_run_update so it doesn't set done/failed on the shared run)
        if has_pipeline:
            _run_modular_pipeline(project_id, run_id, use_preview, tag_filter, skip_run_update=True)
            # Check if pipeline failed
            pipeline_status_file = DATA_DIR / "logs" / f"pipeline_{project_id}_status.json"
            if pipeline_status_file.exists():
                ps = json_mod.loads(pipeline_status_file.read_text(encoding="utf-8"))
                if ps.get("state") == "failed":
                    _update_combined_run("failed", ps.get("detail", "Pipeline failed"))
                    return

        # Phase 2: classic analysis
        if has_classic and classic_steps:
            _run_analysis(project_id, classic_steps, run_id, use_llm_topics, skip_run_update=True)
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


def _run_modular_pipeline(project_id: int, run_id: int, use_preview: bool = False, tag_filter: list[int] = None, skip_run_update: bool = False):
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
        }

        # Load threads - either from DB (scraped) or from preview files (fetched)
        threads = []
        if use_preview:
            # Load from discovered.jsonl across all project jobs
            plog.info("Using preview (fetched) data from staging files...")
            for job in project.scrape_jobs:
                discovered_file = staging_path(job.id, project_id) / "discovered.jsonl"
                if not discovered_file.exists():
                    continue
                items = read_jsonl(discovered_file)
                fetched = [it for it in items if it.get("preview_fetched")]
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
                    [j.id for j in project.scrape_jobs]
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
                                raw_data = json_mod.load(f)
                            for c in raw_data.get("comments", []):
                                comments.append(CommentInput(
                                    comment_id=c.get("id", ""),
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

        # Apply tag filter — only keep threads that match ALL specified tags
        if tag_filter:
            from ...db.models import ThreadTag as ThreadTagModel
            tag_session = get_session()
            # For DB posts, thread_id is the RawPost.id
            # For preview, thread_id is the URL — get matching post IDs by URL
            allowed_ids = None
            for tid in tag_filter:
                matched_post_ids = set(
                    tt.raw_post_id for tt in
                    tag_session.query(ThreadTagModel).filter_by(tag_definition_id=tid, matched=True).all()
                )
                if allowed_ids is None:
                    allowed_ids = matched_post_ids
                else:
                    allowed_ids &= matched_post_ids  # intersection = must match ALL tags

            if allowed_ids is not None:
                if use_preview:
                    # For preview mode, map post URLs to allowed set via RawPost lookup
                    allowed_urls = set()
                    for pid in allowed_ids:
                        rp = tag_session.query(RawPost).get(pid)
                        if rp:
                            allowed_urls.add(rp.source_url)
                    before = len(threads)
                    threads = [t for t in threads if t.source_url in allowed_urls]
                    plog.info(f"Tag filter: {before} → {len(threads)} threads (preview mode, {len(tag_filter)} tags)")
                else:
                    before = len(threads)
                    threads = [t for t in threads if int(t.thread_id) in allowed_ids]
                    plog.info(f"Tag filter: {before} → {len(threads)} threads ({len(tag_filter)} tags)")
            tag_session.close()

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
            with open(outputs_file, "w", encoding="utf-8") as of:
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


def _collect_run_results(run_id: int) -> list[dict]:
    """Load all ThreadAnalysisResult rows for a run, parsed."""
    from ...db.models import ThreadAnalysisResult
    session = get_session()
    rows = session.query(ThreadAnalysisResult).filter_by(analysis_run_id=run_id).all()
    results = []
    for r in rows:
        try:
            rd = json_mod.loads(r.result_json) if r.result_json and r.result_json.strip() else {}
        except Exception:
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

    client = get_client(azure_api_5_4_mini)
    model = azure_api_5_4_mini["deployment"]
    raw = run_gpt(client, model, [
        {"role": "system", "content": "You are an expert analyst. Summarize findings concisely."},
        {"role": "user", "content": "\n".join(prompt_parts)},
    ], response_type="json", max_tokens=4096)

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

    results = _collect_run_results(req.run_id)
    # Collect pairwise comparisons
    comparisons = []
    for r in results:
        if r["analysis_type"] != "pairwise_comparison" or r["error"]:
            continue
        for c in (r["result"].get("comparisons") or []):
            comparisons.append(c)

    if not comparisons:
        return {"comparisons": [], "saved_as": None}

    # Group by pair+dimension
    from collections import defaultdict
    pair_groups = defaultdict(list)
    for c in comparisons:
        key = (tuple(sorted([c.get("entity_a", ""), c.get("entity_b", "")])), c.get("dimension", "overall"))
        pair_groups[key].append(c)

    # Build prompt
    prompt_parts = [
        "For each entity pair and dimension below, multiple threads compared them. "
        "Summarize WHY the winner was preferred across threads. "
        "Return JSON: {\"comparisons\": [{\"entity_a\": \"...\", \"entity_b\": \"...\", "
        "\"dimension\": \"...\", \"winner\": \"...\", \"context\": \"...why...\"}]}\n\n"
    ]
    for (pair, dim), comps in list(pair_groups.items())[:30]:
        a_wins = sum(1 for c in comps if c.get("winner") == pair[0])
        b_wins = sum(1 for c in comps if c.get("winner") == pair[1])
        winner = pair[0] if a_wins >= b_wins else pair[1]
        evidence = [c.get("evidence", "")[:200] for c in comps[:10] if c.get("evidence")]
        prompt_parts.append(f"## {pair[0]} vs {pair[1]} — {dim}\n"
                            f"Winner: {winner} ({a_wins} vs {b_wins})\n"
                            f"Evidence samples: {'; '.join(evidence[:5])}\n\n")

    client = get_client(azure_api_5_4_mini)
    model = azure_api_5_4_mini["deployment"]
    raw = run_gpt(client, model, [
        {"role": "system", "content": "You are an expert analyst. Produce concise comparison summaries."},
        {"role": "user", "content": "\n".join(prompt_parts)},
    ], response_type="json", max_tokens=4096)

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
    results = _collect_run_results(req.run_id)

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
    return {
        "total_unique": len(freq),
        "total_mentions": sum(c for _, c in freq),
        "frequency": [{"tag": t, "count": c} for t, c in freq],
    }


class TagConsolidateRequest(MetaRequest):
    frequency: list[dict] = Field(default_factory=list, description="[{tag, count}] — frequency table from step 1")
    target_categories: int = Field(15, description="Target number of consolidated categories")
    context_hint: str = Field("", description="Optional domain context hint for the LLM")


@router.post("/meta-analysis/tag-consolidate")
def meta_tag_consolidate(req: TagConsolidateRequest):
    """Step 2: LLM suggests consolidated categories and maps each current tag to one.
    Requires the frequency table from step 1."""
    from ...llm.gpt_config import azure_api_5_4_mini
    from ...llm.gpt_tools import get_client, run_gpt, parse_json_string

    freq = req.frequency
    if not freq:
        return {"error": "No frequency data provided. Run tag-frequency first."}

    freq_lines = "\n".join(f"  {item['tag']}: {item['count']} mentions" for item in freq)
    prompt = (
        "You are a taxonomy expert consolidating topic tags from social media analysis.\n\n"
        f"Below is a frequency table of {len(freq)} tags:\n{freq_lines}\n\n"
        f"Consolidate these into approximately {req.target_categories} high-level categories.\n"
        "Guidelines:\n"
        "- Each category name should be short, clear, snake_case\n"
        "- Merge near-duplicates and synonyms into one category\n"
        "- Very rare tags (1-2 mentions) can be grouped under a relevant broader category\n"
        "- Keep important high-frequency tags as their own category when they are distinct\n"
        "- Every original tag must map to exactly one new category\n"
    )
    if req.context_hint:
        prompt += f"- Domain context: {req.context_hint}\n"
    prompt += (
        "\nReturn JSON:\n"
        "{\n"
        '  "categories": [\n'
        '    {"name": "category_name", "description": "what this category covers"}\n'
        "  ],\n"
        '  "mappings": [\n'
        '    {"original": "old_tag", "new_category": "category_name"}\n'
        "  ]\n"
        "}\n"
        "Include ALL original tags in mappings."
    )

    client = get_client(azure_api_5_4_mini)
    model = azure_api_5_4_mini["deployment"]
    raw = run_gpt(client, model, [
        {"role": "system", "content": "You are a taxonomy expert. Consolidate tag lists into clean, well-organized categories."},
        {"role": "user", "content": prompt},
    ], response_type="json", max_tokens=4096)

    parsed = parse_json_string(raw, client, model) if raw else {}
    categories = parsed.get("categories", []) if isinstance(parsed, dict) else []
    mappings = parsed.get("mappings", []) if isinstance(parsed, dict) else []

    # Save to disk
    out_dir = DATA_DIR / "logs" / "meta_analysis" / str(req.run_id)
    out_dir.mkdir(parents=True, exist_ok=True)
    out_file = out_dir / "tag_consolidation.json"
    payload = {
        "categories": categories,
        "mappings": mappings,
        "target_categories": req.target_categories,
        "original_tag_count": len(freq),
        "new_category_count": len(categories),
        "run_id": req.run_id,
    }
    out_file.write_text(json_mod.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    return {
        **payload,
        "saved_as": f"meta_analysis/{req.run_id}/tag_consolidation.json",
    }


class TagApplyRequest(MetaRequest):
    mappings: list[dict] = Field(..., description="[{original, new_category}] — mapping from step 2")


@router.post("/meta-analysis/tag-apply")
def meta_tag_apply(req: TagApplyRequest):
    """Step 3: Apply tag consolidation mappings to ThreadAnalysisResult rows in the DB.
    Adds a 'consolidated_tag' key alongside the original 'tag' — originals are never overwritten.
    Sets has_consolidated_tags=1 on the AnalysisRun so the dashboard knows to use consolidated tags."""
    from ...db.models import ThreadAnalysisResult, AnalysisRun

    # Build lookup: original_tag → new_category
    tag_map = {}
    for m in req.mappings:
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

            changed = False
            if row.analysis_type == "topic_tagging":
                for it in result.get("items", []):
                    old_tag = it.get("tag", "")
                    if old_tag in tag_map:
                        it["consolidated_tag"] = tag_map[old_tag]
                        changed = True
                for fc in result.get("flagged_comments", []):
                    orig_topics = fc.get("topics", [])
                    consolidated = [tag_map.get(t, t) for t in orig_topics]
                    if consolidated != orig_topics:
                        fc["consolidated_topics"] = consolidated
                        changed = True
            elif row.analysis_type == "sentiment":
                for it in result.get("items", []):
                    old_tags = it.get("tags", [])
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

    results = _collect_run_results(req.run_id)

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
    ], response_type="json", max_tokens=4096)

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
