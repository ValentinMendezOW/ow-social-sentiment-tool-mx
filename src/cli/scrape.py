"""
CLI for scraping operations — runnable standalone without the dashboard.
Usage:
    python -m src.cli.scrape reddit discover --subreddit <name> --pages 5
    python -m src.cli.scrape reddit filter --job-id <id> --project-id <id>
    python -m src.cli.scrape reddit scrape --job-id <id>
    python -m src.cli.scrape reddit run --subreddit <name> --pages 5 --project-id <id>
    python -m src.cli.scrape reddit import --file <path>
"""
import click
import uuid
import json
import logging

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
logger = logging.getLogger(__name__)


@click.group()
def cli():
    """Social Sentiment Tool — Scraping CLI."""
    from ..db.models import init_db
    from ..db.store import ensure_dirs
    init_db()
    ensure_dirs()


@cli.group()
def reddit():
    """Reddit scraping commands."""
    pass


@reddit.command()
@click.option("--subreddit", default="", help="Subreddit to scrape")
@click.option("--search-query", default="", help="Reddit search query")
@click.option("--pages", default=5, help="Max pages to scrape")
@click.option("--sort", default="new", help="Sort order (new, hot, top)")
@click.option("--job-id", default=None, help="Resume existing job ID")
def discover(subreddit, search_query, pages, sort, job_id):
    """Phase A: Discover thread links from subreddit or search."""
    from ..scraping.reddit import RedditScraper

    if not job_id:
        job_id = str(uuid.uuid4())
    click.echo(f"Job ID: {job_id}")

    scraper = RedditScraper()
    count = scraper.discover(job_id=job_id, subreddit=subreddit,
                             search_query=search_query, max_pages=pages, sort=sort)
    click.echo(f"Discovered {count} links. Job ID: {job_id}")


@reddit.command("filter")
@click.option("--job-id", required=True, help="Job ID from discover phase")
@click.option("--project-id", required=True, type=int, help="Project ID for relevance context")
@click.option("--threshold", default=0.5, help="Relevance score threshold (0-1)")
@click.option("--prompt", default="", help="Custom relevance prompt")
def filter_cmd(job_id, project_id, threshold, prompt):
    """Phase B: LLM relevance filtering on discovered links."""
    from ..scraping.reddit import RedditScraper

    scraper = RedditScraper()
    count = scraper.filter_relevant(job_id=job_id, project_id=project_id,
                                     relevance_prompt=prompt, threshold=threshold)
    click.echo(f"Found {count} relevant items.")


@reddit.command()
@click.option("--job-id", required=True, help="Job ID from filter phase")
def scrape(job_id):
    """Phase C: Full scrape of relevant threads."""
    from ..scraping.reddit import RedditScraper

    scraper = RedditScraper()
    count = scraper.scrape_full(job_id=job_id)
    click.echo(f"Scraped {count} threads.")


@reddit.command()
@click.option("--subreddit", default="", help="Subreddit to scrape")
@click.option("--search-query", default="", help="Reddit search query")
@click.option("--pages", default=5, help="Max pages to scrape")
@click.option("--sort", default="new", help="Sort order")
@click.option("--project-id", required=True, type=int, help="Project ID")
@click.option("--threshold", default=0.5, help="Relevance threshold")
def run(subreddit, search_query, pages, sort, project_id, threshold):
    """Run all 3 phases: discover → filter → scrape."""
    from ..scraping.reddit import RedditScraper

    job_id = str(uuid.uuid4())
    click.echo(f"Job ID: {job_id}")

    scraper = RedditScraper()

    click.echo("Phase A: Discovering...")
    count = scraper.discover(job_id=job_id, subreddit=subreddit,
                             search_query=search_query, max_pages=pages, sort=sort)
    click.echo(f"  Discovered {count} links.")

    click.echo("Phase B: Filtering...")
    relevant = scraper.filter_relevant(job_id=job_id, project_id=project_id,
                                        threshold=threshold)
    click.echo(f"  Found {relevant} relevant items.")

    click.echo("Phase C: Scraping...")
    scraped = scraper.scrape_full(job_id=job_id)
    click.echo(f"  Scraped {scraped} threads.")

    click.echo(f"Done. Job ID: {job_id}")


@reddit.command("import")
@click.option("--file", "filepath", required=True, type=click.Path(exists=True),
              help="Path to JSONL file matching ScrapedPost schema")
def import_data(filepath):
    """Import externally scraped data into the raw data store."""
    from ..scraping.schemas import ScrapedPost
    from ..db.store import raw_path, append_jsonl
    from ..db.models import get_session, RawPost

    session = get_session()
    imported = 0

    with open(filepath, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                data = json.loads(line)
                post = ScrapedPost(**data)

                # Check dedup
                existing = session.query(RawPost).filter_by(source_url=post.source_url).first()
                if existing:
                    continue

                # Save to filesystem
                dest = raw_path(post.source_type, "import", post.source_id or "batch")
                append_jsonl(dest / "posts.jsonl", post.model_dump(mode="json"))

                # Save to DB
                db_post = RawPost(
                    source_type=post.source_type,
                    source_url=post.source_url,
                    scrape_status=post.scrape_status,
                    file_path=str(dest / "posts.jsonl"),
                    title=post.title,
                    snippet=post.snippet,
                    author=post.author,
                    source_created_date=post.source_created_date,
                    score=post.score,
                    num_comments=post.num_comments,
                    subreddit=post.subreddit,
                    market=post.market,
                )
                session.add(db_post)
                imported += 1

            except Exception as e:
                logger.warning(f"Skipping invalid record: {e}")
                continue

    session.commit()
    session.close()
    click.echo(f"Imported {imported} posts.")


@cli.command("ingest")
@click.option("--source-type", default="reddit", help="Source type to ingest")
def ingest_raw(source_type):
    """Scan data/raw/ and register any unregistered posts into the DB."""
    from ..db.models import get_session, RawPost
    from ..db.store import RAW_DIR, read_jsonl
    from pathlib import Path
    from datetime import datetime

    def parse_dt(val):
        if val is None:
            return None
        if isinstance(val, datetime):
            return val
        try:
            return datetime.fromisoformat(str(val))
        except (ValueError, TypeError):
            return None

    session = get_session()
    raw_dir = RAW_DIR / source_type
    if not raw_dir.exists():
        click.echo(f"No raw data directory for {source_type}")
        return

    ingested = 0
    for jsonl_file in raw_dir.rglob("*.jsonl"):
        records = read_jsonl(jsonl_file)
        for record in records:
            source_url = record.get("source_url", "")
            if not source_url:
                continue
            existing = session.query(RawPost).filter_by(source_url=source_url).first()
            if existing:
                continue

            db_post = RawPost(
                source_type=record.get("source_type", source_type),
                source_url=source_url,
                scrape_status=record.get("scrape_status", "full"),
                file_path=str(jsonl_file),
                title=record.get("title", ""),
                snippet=record.get("snippet", ""),
                author=record.get("author", ""),
                source_created_date=parse_dt(record.get("source_created_date")),
                score=record.get("score", 0),
                num_comments=record.get("num_comments", 0),
                subreddit=record.get("subreddit", ""),
                market=record.get("market", ""),
            )
            session.add(db_post)
            ingested += 1

    session.commit()
    session.close()
    click.echo(f"Ingested {ingested} posts into DB.")


if __name__ == "__main__":
    cli()
