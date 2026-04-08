"""
Data upload routes — JSONL and CSV import for posts.
"""
import csv
import io
import json
import logging
from datetime import datetime
from typing import Optional
from fastapi import APIRouter, Query, UploadFile, File, HTTPException
from ...db.models import get_session, RawPost, ScrapeJob
from ...db.store import raw_path, append_jsonl

logger = logging.getLogger(__name__)
router = APIRouter()


@router.post("/upload")
async def upload_data(
    project_id: int = Query(...),
    file: UploadFile = File(...),
):
    """
    Upload posts via CSV or JSONL file.

    CSV columns (minimum): title, snippet/body, source_url
    Optional columns: author, subreddit, score, num_comments, source_created_date, market, source_type

    JSONL: Each line must be a JSON object with at least title, snippet, source_url.
    """
    filename = file.filename or ""
    content = await file.read()

    if filename.endswith(".jsonl") or filename.endswith(".json"):
        result = _import_jsonl(project_id, content)
    elif filename.endswith(".csv"):
        result = _import_csv(project_id, content)
    else:
        raise HTTPException(status_code=400, detail="Unsupported file type. Use .csv or .jsonl")

    return result


def _import_csv(project_id: int, content: bytes) -> dict:
    """Import posts from CSV content."""
    text = content.decode("utf-8-sig")
    reader = csv.DictReader(io.StringIO(text))

    if not reader.fieldnames:
        raise HTTPException(status_code=400, detail="Empty CSV or no headers")

    # Map flexible column names
    field_map = {f.strip().lower(): f for f in reader.fieldnames}

    session = get_session()
    try:
        # Create a synthetic job for provenance
        import uuid
        job_id = str(uuid.uuid4())
        job = ScrapeJob(
            id=job_id,
            project_id=project_id,
            source_type="csv",
            source_subtype="upload",
            source_config=json.dumps({"filename": "upload"}),
            status="done",
            phase="done",
        )
        session.add(job)
        session.flush()

        imported = 0
        skipped = 0

        for row in reader:
            # Normalize keys
            r = {k.strip().lower(): v for k, v in row.items() if v}

            title = r.get("title", "")
            snippet = r.get("snippet") or r.get("body") or r.get("text") or r.get("content") or ""
            source_url = r.get("source_url") or r.get("url") or r.get("link") or ""

            if not source_url and not title:
                skipped += 1
                continue

            # Generate URL if missing
            if not source_url:
                source_url = f"upload://{job_id}/{imported}"

            # Dedup
            existing = session.query(RawPost).filter_by(source_url=source_url).first()
            if existing:
                skipped += 1
                continue

            # Parse date
            date_str = r.get("source_created_date") or r.get("date") or r.get("created_date") or ""
            date_val = None
            if date_str:
                for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d", "%m/%d/%Y", "%d/%m/%Y"):
                    try:
                        date_val = datetime.strptime(date_str.strip(), fmt)
                        break
                    except ValueError:
                        continue

            post = RawPost(
                scrape_job_id=job_id,
                source_type=r.get("source_type", "csv"),
                source_url=source_url,
                scrape_status="full",
                title=title,
                snippet=snippet[:5000] if snippet else "",
                author=r.get("author", ""),
                source_created_date=date_val,
                score=int(r.get("score", 0) or 0),
                num_comments=int(r.get("num_comments", 0) or 0),
                subreddit=r.get("subreddit", ""),
                market=r.get("market", ""),
            )
            session.add(post)
            imported += 1

        job.total_scraped = imported
        session.commit()
        return {"imported": imported, "skipped": skipped, "job_id": job_id}
    except HTTPException:
        raise
    except Exception as e:
        session.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        session.close()


def _import_jsonl(project_id: int, content: bytes) -> dict:
    """Import posts from JSONL content."""
    text = content.decode("utf-8")
    lines = [l.strip() for l in text.splitlines() if l.strip()]

    if not lines:
        raise HTTPException(status_code=400, detail="Empty file")

    session = get_session()
    try:
        import uuid
        job_id = str(uuid.uuid4())
        job = ScrapeJob(
            id=job_id,
            project_id=project_id,
            source_type="jsonl",
            source_subtype="upload",
            source_config=json.dumps({"filename": "upload"}),
            status="done",
            phase="done",
        )
        session.add(job)
        session.flush()

        imported = 0
        skipped = 0

        for line in lines:
            try:
                r = json.loads(line)
            except json.JSONDecodeError:
                skipped += 1
                continue

            source_url = r.get("source_url") or r.get("url") or ""
            title = r.get("title", "")

            if not source_url and not title:
                skipped += 1
                continue

            if not source_url:
                source_url = f"upload://{job_id}/{imported}"

            # Dedup
            existing = session.query(RawPost).filter_by(source_url=source_url).first()
            if existing:
                skipped += 1
                continue

            date_val = None
            date_str = r.get("source_created_date") or r.get("date") or ""
            if date_str:
                if isinstance(date_str, str):
                    for fmt in ("%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d"):
                        try:
                            date_val = datetime.strptime(date_str[:19], fmt)
                            break
                        except ValueError:
                            continue

            snippet = r.get("snippet") or r.get("body") or r.get("text") or ""

            post = RawPost(
                scrape_job_id=job_id,
                source_type=r.get("source_type", "jsonl"),
                source_url=source_url,
                scrape_status=r.get("scrape_status", "full"),
                title=title,
                snippet=snippet[:5000] if snippet else "",
                author=r.get("author", ""),
                source_created_date=date_val,
                score=int(r.get("score", 0) or 0),
                num_comments=int(r.get("num_comments", 0) or 0),
                subreddit=r.get("subreddit", ""),
                market=r.get("market", ""),
            )
            session.add(post)
            imported += 1

            # Also save to filesystem
            dest = raw_path(post.source_type, "upload", job_id)
            append_jsonl(dest / "posts.jsonl", r)

        job.total_scraped = imported
        session.commit()
        return {"imported": imported, "skipped": skipped, "job_id": job_id}
    except HTTPException:
        raise
    except Exception as e:
        session.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        session.close()
