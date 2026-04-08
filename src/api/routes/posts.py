"""
Posts feed routes — search, filter, paginate individual posts.
"""
import json as json_module
from typing import Optional
from fastapi import APIRouter, Query
from ...db.models import get_session, RawPost, PostAnalysis, ScrapeJob

router = APIRouter()


@router.get("")
def list_posts(
    keyword: Optional[str] = Query(None),
    source: Optional[str] = Query(None),
    subreddit: Optional[str] = Query(None),
    sentiment: Optional[str] = Query(None),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
    project_id: Optional[int] = Query(None),
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=1, le=100),
):
    """Paginated post listing with filters."""
    session = get_session()
    q = session.query(RawPost)

    if keyword:
        q = q.filter(
            (RawPost.title.ilike(f"%{keyword}%")) | (RawPost.snippet.ilike(f"%{keyword}%"))
        )
    if source:
        q = q.filter(RawPost.source_type == source)
    if subreddit:
        q = q.filter(RawPost.subreddit == subreddit)
    if date_from:
        q = q.filter(RawPost.source_created_date >= date_from)
    if date_to:
        q = q.filter(RawPost.source_created_date <= date_to)

    if sentiment and project_id:
        q = q.join(PostAnalysis, PostAnalysis.raw_post_id == RawPost.id).filter(
            PostAnalysis.project_id == project_id,
            PostAnalysis.sentiment_label == sentiment
        )

    total = q.count()
    posts = q.order_by(RawPost.source_created_date.desc()).offset(
        (page - 1) * page_size
    ).limit(page_size).all()

    # Get analysis data if project_id provided
    analysis_map = {}
    if project_id and posts:
        post_ids = [p.id for p in posts]
        analyses = session.query(PostAnalysis).filter(
            PostAnalysis.project_id == project_id,
            PostAnalysis.raw_post_id.in_(post_ids)
        ).all()
        analysis_map = {a.raw_post_id: a for a in analyses}

    # Get job metadata for provenance
    job_ids = set(p.scrape_job_id for p in posts if p.scrape_job_id)
    job_map = {}
    if job_ids:
        jobs = session.query(ScrapeJob).filter(ScrapeJob.id.in_(job_ids)).all()
        for j in jobs:
            cfg = json_module.loads(j.source_config) if j.source_config else {}
            job_map[j.id] = {
                "job_id": j.id,
                "source_type": j.source_type,
                "subreddits": cfg.get("subreddits", [cfg.get("subreddit", "")]),
                "search_queries": cfg.get("search_queries", [cfg.get("search_query", "")]),
                "sort": cfg.get("sort", ""),
                "scraped_at": str(j.created_at) if j.created_at else None,
            }

    result = []
    for p in posts:
        entry = {
            "id": p.id,
            "source_type": p.source_type,
            "source_url": p.source_url,
            "title": p.title,
            "snippet": p.snippet,
            "author": p.author,
            "subreddit": p.subreddit,
            "score": p.score,
            "num_comments": p.num_comments,
            "source_created_date": str(p.source_created_date) if p.source_created_date else None,
            "market": p.market,
            "job": job_map.get(p.scrape_job_id),
        }

        a = analysis_map.get(p.id)
        if a:
            entry["sentiment"] = {
                "label": a.sentiment_label,
                "score": a.sentiment_score,
                "impact_score": a.impact_score,
            }

        result.append(entry)

    session.close()
    return {
        "total": total,
        "page": page,
        "page_size": page_size,
        "posts": result,
    }


@router.get("/{post_id}")
def get_post(post_id: int, project_id: Optional[int] = Query(None)):
    """Get full post detail including analysis."""
    session = get_session()
    post = session.query(RawPost).get(post_id)
    if not post:
        session.close()
        from fastapi import HTTPException
        raise HTTPException(status_code=404, detail="Post not found")

    entry = {
        "id": post.id,
        "source_type": post.source_type,
        "source_url": post.source_url,
        "scrape_status": post.scrape_status,
        "title": post.title,
        "snippet": post.snippet,
        "author": post.author,
        "subreddit": post.subreddit,
        "score": post.score,
        "num_comments": post.num_comments,
        "source_created_date": str(post.source_created_date) if post.source_created_date else None,
        "market": post.market,
        "metadata": json_module.loads(post.metadata_json) if post.metadata_json else {},
    }

    # Job provenance
    if post.scrape_job_id:
        job = session.query(ScrapeJob).get(post.scrape_job_id)
        if job:
            cfg = json_module.loads(job.source_config) if job.source_config else {}
            entry["job"] = {
                "job_id": job.id,
                "source_type": job.source_type,
                "subreddits": cfg.get("subreddits", [cfg.get("subreddit", "")]),
                "search_queries": cfg.get("search_queries", [cfg.get("search_query", "")]),
                "sort": cfg.get("sort", ""),
                "scraped_at": str(job.created_at) if job.created_at else None,
            }

    if project_id:
        analysis = session.query(PostAnalysis).filter_by(
            raw_post_id=post.id, project_id=project_id
        ).first()
        if analysis:
            entry["sentiment"] = {
                "label": analysis.sentiment_label,
                "score": analysis.sentiment_score,
                "language": analysis.language,
                "impact_score": analysis.impact_score,
                "emotions": json_module.loads(analysis.emotions_json) if analysis.emotions_json else [],
                "aspects": json_module.loads(analysis.aspects_json) if analysis.aspects_json else [],
                "summary": analysis.summary or "",
                "intent": analysis.intent or "",
                "audience_type": analysis.audience_type or "",
                "toxicity_score": analysis.toxicity_score,
                "actionability_score": analysis.actionability_score,
                "entities": json_module.loads(analysis.entities_json) if analysis.entities_json else [],
                "key_claims": json_module.loads(analysis.key_claims_json) if analysis.key_claims_json else [],
                "narrative_tags": json_module.loads(analysis.narrative_tags_json) if analysis.narrative_tags_json else [],
            }

    session.close()
    return entry
