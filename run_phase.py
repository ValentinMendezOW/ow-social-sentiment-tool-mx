"""
Standalone phase runner — runs any pipeline phase in its own process.
Can survive tool restarts. Usage:

    python run_phase.py <job_id> <phase> [--workers N] [--rate SECS] [options]

Phases: discover, fetch, filter, scrape, combine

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

PHASE_STATUS = {
    "discover": ("discovering", "discovered", "discover"),
    "fetch":    ("fetching",    "fetched",    "filter"),
    "filter":   ("filtering",   "filtered",   "scrape"),
    "scrape":   ("scraping",    "scraped",    "combine"),
    "combine":  ("combining",   "done",       "done"),
}


def _reddit_market_filter_kwargs(config: dict) -> dict:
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


# Status to fall back to on cancel/interrupt per phase
CANCEL_STATUS = {
    "discover": "pending",
    "fetch":    "discovered",
    "filter":   "fetched",
    "scrape":   "filtered",
    "combine":  "scraped",
}


def main():
    parser = argparse.ArgumentParser(description="Run a pipeline phase for a scrape job")
    parser.add_argument("job_id", help="The job ID")
    parser.add_argument("phase", choices=["discover", "fetch", "filter", "scrape", "combine"],
                        help="The phase to run")
    parser.add_argument("--workers", type=int, default=4, help="Concurrent workers")
    parser.add_argument("--rate", type=float, default=4.0, help="Seconds between requests")
    # Fetch-specific
    parser.add_argument("--full", action="store_true", help="Fetch full content + all comments")
    parser.add_argument("--top-n", type=int, default=0, help="Only fetch top N by score (0=all)")
    parser.add_argument("--max-comments", type=int, default=10, help="Max comments per thread")
    # Filter-specific
    parser.add_argument("--fresh", action="store_true", help="Archive current filter index and re-run")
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
    active_status, done_status, next_phase = PHASE_STATUS[args.phase]

    logger.info(f"Job {args.job_id} | project={project_id} | phase={args.phase}")
    logger.info(f"Settings: workers={args.workers}, rate={args.rate}s")

    # Update DB status
    job.status = active_status
    job.phase = args.phase
    session.commit()
    session.close()

    # Update manifest
    manifest = read_manifest(args.job_id, project_id) or {}
    manifest["status"] = active_status
    manifest["phase"] = args.phase
    manifest["detached"] = True
    manifest["updated_at"] = datetime.now(timezone.utc).isoformat()
    write_manifest(args.job_id, manifest, project_id)

    from src.scraping.reddit import RedditScraper

    try:
        if args.phase == "discover":
            scraper = RedditScraper(rate_limit_seconds=args.rate, max_workers=args.workers)
            count = scraper.discover(
                job_id=args.job_id,
                project_id=project_id,
                subreddits=config.get("subreddits", []),
                search_queries=config.get("search_queries", []),
                max_pages=config.get("max_pages", 40),
                sort=config.get("sort", "new"),
                time_filter=config.get("time_filter", "all"),
                search_sort=config.get("search_sort", "relevance"),
                search_time_filter=config.get("search_time_filter", "year"),
                min_score=config.get("min_score", 0),
                min_comments=config.get("min_comments", 0),
                cartesian_mode=config.get("cartesian_mode", False),
                max_posts_per_search=config.get("max_posts_per_search", 0),
                date_from=config.get("date_from", ""),
                date_to=config.get("date_to", ""),
                **_reddit_market_filter_kwargs(config),
            )
            logger.info(f"Discover complete: {count} threads discovered")
            _finish(args.job_id, project_id, done_status, next_phase,
                    total_discovered=count)

        elif args.phase == "fetch":
            scraper = RedditScraper(rate_limit_seconds=args.rate, max_workers=args.workers)
            fetched = scraper.preview_threads(
                job_id=args.job_id,
                project_id=project_id,
                max_comments=args.max_comments,
                fetch_top_n=args.top_n,
                fetch_full=args.full,
            )
            logger.info(f"Fetch complete: {fetched} threads fetched")
            if args.full:
                # Full Fetch: bypass filter/scrape/combine, write directly to DB
                logger.info("Full Fetch mode — auto-combining all items into DB...")
                from src.api.routes.jobs import _auto_combine_full_fetch
                _auto_combine_full_fetch(args.job_id, project_id, logger, config)
            else:
                _finish(args.job_id, project_id, done_status, next_phase)

        elif args.phase == "filter":
            scraper = RedditScraper()
            relevant = scraper.filter_relevant(
                job_id=args.job_id,
                project_id=project_id,
                relevance_prompt=config.get("filter_prompt", ""),
                threshold=config.get("relevance_threshold", 0.5),
                extra_topics=config.get("filter_topics", []),
                filter_mode=config.get("filter_mode", "llm"),
                filter_keywords=config.get("filter_keywords", []),
                fresh=args.fresh,
            )
            logger.info(f"Filter complete: {relevant} relevant threads")
            _finish(args.job_id, project_id, done_status, next_phase,
                    total_relevant=relevant)

        elif args.phase == "scrape":
            scraper = RedditScraper(rate_limit_seconds=args.rate, max_workers=args.workers)
            scraped = scraper.scrape_full(
                job_id=args.job_id,
                project_id=project_id,
            )
            logger.info(f"Scrape complete: {scraped} total kept items")
            _finish(args.job_id, project_id, done_status, next_phase,
                    total_scraped=scraped)

        elif args.phase == "combine":
            scraper = RedditScraper()
            combined = scraper.combine(
                job_id=args.job_id,
                project_id=project_id,
                confidence_threshold=config.get("relevance_threshold", 0.5),
                **_reddit_market_filter_kwargs(config),
            )
            logger.info(f"Combine complete: {combined} posts written to DB")
            _finish(args.job_id, project_id, done_status, next_phase,
                    total_scraped=combined)

    except KeyboardInterrupt:
        logger.info("Interrupted by user — progress saved, you can resume later")
        cancel_status = CANCEL_STATUS[args.phase]
        session = get_session()
        job = session.get(ScrapeJob, args.job_id)
        if job:
            job.status = cancel_status
            session.commit()
        session.close()
    except Exception as e:
        logger.error(f"{args.phase} failed: {e}", exc_info=True)
        session = get_session()
        job = session.get(ScrapeJob, args.job_id)
        if job:
            job.status = "failed"
            job.error_message = str(e)[:500]
            session.commit()
        session.close()
        sys.exit(1)


def _finish(job_id, project_id, status, phase, **extra_fields):
    """Update DB and manifest on successful completion."""
    from src.db.models import get_session, ScrapeJob
    from src.db.store import read_manifest, write_manifest

    session = get_session()
    job = session.get(ScrapeJob, job_id)
    if job:
        job.status = status
        job.phase = phase
        for k, v in extra_fields.items():
            if hasattr(job, k):
                setattr(job, k, v)
        session.commit()
    session.close()

    manifest = read_manifest(job_id, project_id) or {}
    manifest["status"] = status
    manifest["phase"] = phase
    manifest.pop("detached", None)
    manifest["updated_at"] = datetime.now(timezone.utc).isoformat()
    for k, v in extra_fields.items():
        manifest[k] = v
    write_manifest(job_id, manifest, project_id)


if __name__ == "__main__":
    main()
