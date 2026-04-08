"""
Data Overview routes — mirrors the OW Social "Data Overview" page.
Provides: total mentions, mentions over time, volume by source, top words, top topics.
"""
from datetime import datetime
from typing import Optional
from fastapi import APIRouter, Query
from sqlalchemy import func, String, and_
from ...db.models import get_session, RawPost, PostAnalysis, PostTopic, Topic, Keyword, ScrapeJob

router = APIRouter()


def _scope_to_project(q, project_id):
    """Narrow a RawPost query to posts belonging to a project (via ScrapeJob)."""
    if project_id is not None:
        q = q.join(ScrapeJob, RawPost.scrape_job_id == ScrapeJob.id).filter(ScrapeJob.project_id == project_id)
    return q


@router.get("/mentions")
def mentions_overview(
    project_id: int = Query(...),
    keyword: Optional[str] = Query(None),
    source: Optional[str] = Query(None),
    subreddit: Optional[str] = Query(None),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
):
    """Overall mentions count and daily time series."""
    session = get_session()
    try:
        q = session.query(RawPost)
        q = _scope_to_project(q, project_id)
        q = _apply_filters(q, keyword, source, subreddit, date_from, date_to)

        total = q.count()

        daily = (
            q.with_entities(
                func.date(RawPost.source_created_date).label("day"),
                func.count(RawPost.id).label("count")
            )
            .filter(RawPost.source_created_date.isnot(None))
            .group_by("day")
            .order_by("day")
            .all()
        )

        return {
            "total_mentions": total,
            "daily": [{"date": str(d.day), "count": d.count} for d in daily],
        }
    finally:
        session.close()


@router.get("/volume-by-source")
def volume_by_source(
    project_id: int = Query(...),
    keyword: Optional[str] = Query(None),
    source: Optional[str] = Query(None),
    subreddit: Optional[str] = Query(None),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
):
    """Volume breakdown by source type."""
    session = get_session()
    try:
        q = session.query(
            RawPost.source_type, func.count(RawPost.id).label("count")
        )
        q = _scope_to_project(q, project_id)
        q = _apply_filters(q, keyword, source, subreddit, date_from, date_to)
        q = q.group_by(RawPost.source_type)
        rows = q.all()
        total = sum(r.count for r in rows)
        return {
            "total": total,
            "sources": [
                {"source": r.source_type, "count": r.count,
                 "percentage": round(r.count / total * 100, 1) if total else 0}
                for r in rows
            ],
        }
    finally:
        session.close()


@router.get("/top-words")
def top_words(
    project_id: int = Query(...),
    limit: int = Query(30),
    run_id: Optional[int] = Query(None),
    keyword: Optional[str] = Query(None),
    source: Optional[str] = Query(None),
    subreddit: Optional[str] = Query(None),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
):
    """Top co-mentioned words (organic) with sentiment context."""
    session = get_session()
    try:
        q = session.query(
            Keyword.word,
            func.sum(Keyword.tfidf_score).label("total_score"),
            func.count(Keyword.id).label("count"),
            Keyword.sentiment_context,
        ).filter(Keyword.is_phrase == False, Keyword.word != "")

        if run_id:
            q = q.filter(Keyword.analysis_run_id == run_id)

        # Always join RawPost for project scoping
        q = q.join(RawPost, Keyword.raw_post_id == RawPost.id)
        q = _scope_to_project(q, project_id)
        q = _apply_filters(q, keyword, source, subreddit, date_from, date_to)

        q = q.group_by(Keyword.word).order_by(func.count(Keyword.id).desc()).limit(limit)
        rows = q.all()
        return [{"word": r.word, "count": r.count, "score": round(r.total_score, 3),
                 "sentiment_context": r.sentiment_context or ""} for r in rows]
    finally:
        session.close()


@router.get("/top-phrases")
def top_phrases(
    project_id: int = Query(...),
    limit: int = Query(30),
    run_id: Optional[int] = Query(None),
    keyword: Optional[str] = Query(None),
    source: Optional[str] = Query(None),
    subreddit: Optional[str] = Query(None),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
):
    """Top co-mentioned phrases with sentiment context."""
    session = get_session()
    try:
        q = session.query(
            Keyword.phrase,
            func.sum(Keyword.tfidf_score).label("total_score"),
            func.count(Keyword.id).label("count"),
            Keyword.sentiment_context,
        ).filter(Keyword.is_phrase == True, Keyword.phrase != "")

        if run_id:
            q = q.filter(Keyword.analysis_run_id == run_id)

        q = q.join(RawPost, Keyword.raw_post_id == RawPost.id)
        q = _scope_to_project(q, project_id)
        q = _apply_filters(q, keyword, source, subreddit, date_from, date_to)

        q = q.group_by(Keyword.phrase).order_by(func.count(Keyword.id).desc()).limit(limit)
        rows = q.all()
        return [{"phrase": r.phrase, "count": r.count, "score": round(r.total_score, 3),
                 "sentiment_context": r.sentiment_context or ""} for r in rows]
    finally:
        session.close()


@router.get("/co-mentions")
def co_mentions(
    project_id: int = Query(...),
    term: str = Query(..., description="The selected word or phrase to find co-mentions for"),
    term_type: str = Query("word", description="'word' or 'phrase'"),
    limit: int = Query(30),
    run_id: Optional[int] = Query(None),
    keyword: Optional[str] = Query(None),
    source: Optional[str] = Query(None),
    subreddit: Optional[str] = Query(None),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
):
    """Find words/phrases that co-occur with the selected term across the same posts."""
    session = get_session()
    try:
        # Step 1: Find all post IDs containing the selected term
        post_q = session.query(Keyword.raw_post_id).filter(
            Keyword.word == term if term_type == "word" else Keyword.phrase == term
        )
        if run_id:
            post_q = post_q.filter(Keyword.analysis_run_id == run_id)

        # Apply project scoping and filters via RawPost join
        post_q = post_q.join(RawPost, Keyword.raw_post_id == RawPost.id)
        post_q = _scope_to_project(post_q, project_id)
        post_q = _apply_filters(post_q, keyword, source, subreddit, date_from, date_to)

        post_ids = [r[0] for r in post_q.distinct().all()]

        if not post_ids:
            return {"term": term, "term_type": term_type, "total_posts": 0, "co_words": [], "co_phrases": []}

        # Step 2: Get all other words in those posts (excluding the selected term)
        word_q = (
            session.query(
                Keyword.word,
                func.count(func.distinct(Keyword.raw_post_id)).label("co_count"),
                func.sum(Keyword.tfidf_score).label("total_score"),
            )
            .filter(
                Keyword.raw_post_id.in_(post_ids),
                Keyword.is_phrase == False,
                Keyword.word != "",
                Keyword.word != term,
            )
        )
        if run_id:
            word_q = word_q.filter(Keyword.analysis_run_id == run_id)
        word_q = word_q.group_by(Keyword.word).order_by(func.count(func.distinct(Keyword.raw_post_id)).desc()).limit(limit)
        co_words = word_q.all()

        # Step 3: Get all other phrases in those posts
        phrase_q = (
            session.query(
                Keyword.phrase,
                func.count(func.distinct(Keyword.raw_post_id)).label("co_count"),
                func.sum(Keyword.tfidf_score).label("total_score"),
            )
            .filter(
                Keyword.raw_post_id.in_(post_ids),
                Keyword.is_phrase == True,
                Keyword.phrase != "",
                Keyword.phrase != term,
            )
        )
        if run_id:
            phrase_q = phrase_q.filter(Keyword.analysis_run_id == run_id)
        phrase_q = phrase_q.group_by(Keyword.phrase).order_by(func.count(func.distinct(Keyword.raw_post_id)).desc()).limit(limit)
        co_phrases = phrase_q.all()

        return {
            "term": term,
            "term_type": term_type,
            "total_posts": len(post_ids),
            "co_words": [
                {"word": r.word, "co_count": r.co_count, "score": round(r.total_score, 3)}
                for r in co_words
            ],
            "co_phrases": [
                {"phrase": r.phrase, "co_count": r.co_count, "score": round(r.total_score, 3)}
                for r in co_phrases
            ],
        }
    finally:
        session.close()


@router.get("/subreddits")
def list_subreddits(
    project_id: int = Query(...),
):
    """List distinct subreddits for posts in this project."""
    session = get_session()
    try:
        q = (
            session.query(RawPost.subreddit, func.count(RawPost.id).label("count"))
            .filter(RawPost.subreddit.isnot(None), RawPost.subreddit != "")
        )
        q = _scope_to_project(q, project_id)
        q = q.group_by(RawPost.subreddit).order_by(func.count(RawPost.id).desc())
        rows = q.all()
        return [{"subreddit": r.subreddit, "count": r.count} for r in rows]
    finally:
        session.close()


@router.get("/top-topics")
def top_topics(
    project_id: int = Query(...),
    limit: int = Query(20),
    keyword: Optional[str] = Query(None),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
):
    """Top pre-defined topics by post count."""
    session = get_session()
    try:
        q = (
            session.query(
                Topic.name, Topic.group_name, func.count(PostTopic.id).label("count")
            )
            .join(PostTopic, PostTopic.topic_id == Topic.id)
            .filter(Topic.project_id == project_id)
        )

        if keyword or date_from or date_to:
            q = q.join(RawPost, PostTopic.raw_post_id == RawPost.id)
            q = _apply_filters(q, keyword, None, None, date_from, date_to)

        q = q.group_by(Topic.name, Topic.group_name).order_by(func.count(PostTopic.id).desc()).limit(limit)
        rows = q.all()

        total = sum(r.count for r in rows)
        return [
            {"topic": r.name, "group": r.group_name, "count": r.count,
             "percentage": round(r.count / total * 100, 1) if total else 0}
            for r in rows
        ]
    finally:
        session.close()


def _apply_filters(q, keyword=None, source=None, subreddit=None, date_from=None, date_to=None):
    """Apply common filters to a query."""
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
    return q
