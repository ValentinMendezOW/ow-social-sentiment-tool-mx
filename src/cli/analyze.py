"""
CLI for analysis operations — runnable standalone without the dashboard.
Usage:
    python -m src.cli.analyze sentiment --project-id <id>
    python -m src.cli.analyze topics discover --project-id <id>
    python -m src.cli.analyze topics classify --project-id <id>
    python -m src.cli.analyze topics tag-rules --project-id <id>
    python -m src.cli.analyze keywords --project-id <id>
"""
import click
import logging

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")


@click.group()
def cli():
    """Social Sentiment Tool — Analysis CLI."""
    from ..db.models import init_db
    from ..db.store import ensure_dirs
    init_db()
    ensure_dirs()


@cli.command()
@click.option("--project-id", required=True, type=int, help="Project ID")
@click.option("--max-posts", default=None, type=int, help="Max posts to analyze")
@click.option("--batch-size", default=20, type=int, help="Batch size for parallel LLM calls")
def sentiment(project_id, max_posts, batch_size):
    """Run sentiment and aspect analysis on posts."""
    from ..analysis.sentiment import analyze_posts
    from ..db.models import get_session, Project

    session = get_session()
    project = session.query(Project).get(project_id)
    if not project:
        click.echo(f"Project {project_id} not found.")
        session.close()
        return

    aspects = project.get_aspect_categories()
    session.close()

    count = analyze_posts(project_id, aspect_categories=aspects,
                          max_posts=max_posts, batch_size=batch_size)
    click.echo(f"Analyzed {count} posts.")


@cli.group()
def topics():
    """Topic management commands."""
    pass


@topics.command("discover")
@click.option("--project-id", required=True, type=int, help="Project ID")
@click.option("--sample-size", default=200, type=int, help="Number of posts to sample")
def discover_topics(project_id, sample_size):
    """Use LLM to discover topic taxonomy from posts."""
    from ..analysis.topics import discover_taxonomy

    categories = discover_taxonomy(project_id, sample_size)
    click.echo(f"Discovered {len(categories)} categories:")
    for cat in categories:
        click.echo(f"  - {cat['name']}: {cat.get('description', '')}")


@topics.command("classify")
@click.option("--project-id", required=True, type=int, help="Project ID")
@click.option("--batch-size", default=20, type=int, help="Batch size")
def classify_topics(project_id, batch_size):
    """Classify posts into LLM-discovered topics."""
    from ..analysis.topics import classify_posts_llm

    count = classify_posts_llm(project_id, batch_size)
    click.echo(f"Classified {count} posts.")


@topics.command("tag-rules")
@click.option("--project-id", required=True, type=int, help="Project ID")
def tag_rules(project_id):
    """Apply rule-based topic tagging."""
    from ..analysis.topics import tag_posts_with_rules

    count = tag_posts_with_rules(project_id)
    click.echo(f"Tagged {count} post-topic pairs.")


@cli.command()
def keywords():
    """Extract TF-IDF keywords and phrases from all posts."""
    from ..analysis.comention import extract_keywords

    count = extract_keywords()
    click.echo(f"Extracted {count} keyword entries.")


@cli.group()
def summarize():
    """Hierarchical summarization commands."""
    pass


@summarize.command("threads")
@click.option("--project-id", required=True, type=int, help="Project ID")
@click.option("--max-threads", default=None, type=int, help="Max threads to summarize")
def summarize_threads_cmd(project_id, max_threads):
    """Summarize individual threads via LLM."""
    from ..analysis.summarization import summarize_threads
    count = summarize_threads(project_id, max_threads=max_threads)
    click.echo(f"Summarized {count} threads.")


@summarize.command("categories")
@click.option("--project-id", required=True, type=int, help="Project ID")
def summarize_categories_cmd(project_id):
    """Synthesize category-level summaries from thread summaries."""
    from ..analysis.summarization import summarize_categories
    count = summarize_categories(project_id)
    click.echo(f"Synthesized {count} category summaries.")


@summarize.command("overall")
@click.option("--project-id", required=True, type=int, help="Project ID")
def summarize_overall_cmd(project_id):
    """Produce executive overall summary from category summaries."""
    from ..analysis.summarization import summarize_overall
    result = summarize_overall(project_id)
    click.echo(f"Overall summary keys: {list(result.keys())}")


@summarize.command("full")
@click.option("--project-id", required=True, type=int, help="Project ID")
@click.option("--max-threads", default=None, type=int, help="Max threads to summarize")
def summarize_full_cmd(project_id, max_threads):
    """Run full 3-level summarization pipeline."""
    from ..analysis.summarization import run_full_summarization
    result = run_full_summarization(project_id, max_threads=max_threads)
    click.echo(f"Full summarization complete. Keys: {list(result.keys())}")


if __name__ == "__main__":
    cli()
