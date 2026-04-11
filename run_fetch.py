"""
Standalone fetch script — runs the fetch (preview) phase in its own process.
Can survive tool restarts. Usage:

    python run_fetch.py <job_id> [--full] [--top-n N] [--workers N] [--rate SECS]

Progress is saved to the same staging files the main tool reads, so the UI
will reflect progress on next refresh.
"""
import argparse
import json
import logging
import sys
import os
from datetime import datetime, timezone

# Ensure project root is on sys.path
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger(__name__)


def main():
    parser = argparse.ArgumentParser(description="Run fetch phase for a scrape job")
    parser.add_argument("job_id", help="The job ID to fetch")
    parser.add_argument("--full", action="store_true", help="Fetch full content + all comments")
    parser.add_argument("--top-n", type=int, default=0, help="Only fetch top N by score (0=all)")
    parser.add_argument("--workers", type=int, default=4, help="Concurrent workers")
    parser.add_argument("--rate", type=float, default=4.0, help="Seconds between requests")
    parser.add_argument("--max-comments", type=int, default=10, help="Max comments per thread (preview mode)")
    args = parser.parse_args()

    from src.db.models import get_session, ScrapeJob
    from src.db.store import read_manifest, write_manifest

    # Load job from DB
    session = get_session()
    job = session.get(ScrapeJob, args.job_id)
    if not job:
        logger.error(f"Job {args.job_id} not found")
        sys.exit(1)

    project_id = job.project_id
    config = json.loads(job.source_config) if job.source_config else {}
    logger.info(f"Job {args.job_id} | project={project_id} | status={job.status} | phase={job.phase}")
    logger.info(f"Settings: full={args.full}, top_n={args.top_n}, workers={args.workers}, rate={args.rate}s")

    # Update DB status
    job.status = "previewing"
    job.phase = "preview"
    session.commit()
    session.close()

    # Update manifest status so the API can detect detached progress after restarts.
    manifest = read_manifest(args.job_id, project_id) or {}
    manifest["status"] = "previewing"
    manifest["phase"] = "preview"
    if "total_discovered" not in manifest:
        manifest["total_discovered"] = 0
    manifest["updated_at"] = datetime.now(timezone.utc).isoformat()
    write_manifest(args.job_id, manifest, project_id)

    # Run fetch
    from src.scraping.reddit import RedditScraper
    scraper = RedditScraper(rate_limit_seconds=args.rate, max_workers=args.workers)

    try:
        previewed = scraper.preview_threads(
            job_id=args.job_id,
            project_id=project_id,
            max_comments=args.max_comments,
            fetch_top_n=args.top_n,
            fetch_full=args.full,
        )
        logger.info(f"Fetch complete: {previewed} threads fetched")

        # Update DB
        session = get_session()
        job = session.get(ScrapeJob, args.job_id)
        if job:
            job.status = "previewed"
            job.phase = "filter"
            session.commit()
        session.close()

    except KeyboardInterrupt:
        logger.info("Interrupted by user — progress saved, you can resume later")
        session = get_session()
        job = session.get(ScrapeJob, args.job_id)
        if job:
            job.status = "discovered"
            session.commit()
        session.close()
    except Exception as e:
        logger.error(f"Fetch failed: {e}", exc_info=True)
        session = get_session()
        job = session.get(ScrapeJob, args.job_id)
        if job:
            job.status = "failed"
            job.error_message = str(e)[:500]
            session.commit()
        session.close()
        sys.exit(1)


if __name__ == "__main__":
    main()
