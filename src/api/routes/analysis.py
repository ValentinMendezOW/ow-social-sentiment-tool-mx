"""
Analysis routes — Trends, Sentiment, Co-Mention, Heatmap, Entities, Intents, Narratives.
"""
import json as json_module
from typing import Optional
from fastapi import APIRouter, Query
from sqlalchemy import func
from ...db.models import (
    get_session, RawPost, PostAnalysis, PostTopic, Topic, Keyword, PostEntity, AnalysisRun
)

router = APIRouter()


def _resolve_run_id(session, project_id: int, run_id: Optional[int]) -> Optional[int]:
    """Resolve run_id: if provided use it, otherwise find the latest completed run."""
    if run_id:
        return run_id
    latest = (
        session.query(AnalysisRun.id)
        .filter_by(project_id=project_id, status="done")
        .order_by(AnalysisRun.id.desc())
        .first()
    )
    return latest[0] if latest else None


def _run_filter(q, run_id, model=PostAnalysis):
    """Apply analysis_run_id filter if resolved."""
    if run_id:
        return q.filter(model.analysis_run_id == run_id)
    return q


@router.get("/sentiment-distribution")
def sentiment_distribution(
    project_id: int = Query(...),
    run_id: Optional[int] = Query(None),
    keyword: Optional[str] = Query(None),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
):
    """Sentiment label distribution (positive/negative/neutral/mixed)."""
    session = get_session()
    rid = _resolve_run_id(session, project_id, run_id)
    q = (
        session.query(
            PostAnalysis.sentiment_label,
            func.count(PostAnalysis.id).label("count")
        )
        .filter(PostAnalysis.project_id == project_id)
    )
    q = _run_filter(q, rid)
    if keyword or date_from or date_to:
        q = q.join(RawPost, PostAnalysis.raw_post_id == RawPost.id)
        if keyword:
            q = q.filter(
                (RawPost.title.ilike(f"%{keyword}%")) | (RawPost.snippet.ilike(f"%{keyword}%"))
            )
        if date_from:
            q = q.filter(RawPost.source_created_date >= date_from)
        if date_to:
            q = q.filter(RawPost.source_created_date <= date_to)

    q = q.group_by(PostAnalysis.sentiment_label)
    rows = q.all()
    total = sum(r.count for r in rows)
    session.close()

    pos = next((r.count for r in rows if r.sentiment_label == "positive"), 0)
    neg = next((r.count for r in rows if r.sentiment_label == "negative"), 0)
    net_sentiment = (pos - neg) / total if total else 0

    return {
        "total": total,
        "net_sentiment": round(net_sentiment, 3),
        "distribution": [
            {"label": r.sentiment_label, "count": r.count,
             "percentage": round(r.count / total * 100, 1) if total else 0}
            for r in rows
        ],
    }


@router.get("/sentiment-trend")
def sentiment_trend(
    project_id: int = Query(...),
    run_id: Optional[int] = Query(None),
    keyword: Optional[str] = Query(None),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
):
    """Daily average sentiment score over time."""
    session = get_session()
    rid = _resolve_run_id(session, project_id, run_id)
    q = (
        session.query(
            func.date(RawPost.source_created_date).label("day"),
            func.avg(PostAnalysis.sentiment_score).label("avg_score"),
            func.count(PostAnalysis.id).label("count")
        )
        .join(RawPost, PostAnalysis.raw_post_id == RawPost.id)
        .filter(PostAnalysis.project_id == project_id)
        .filter(RawPost.source_created_date.isnot(None))
    )
    q = _run_filter(q, rid)
    if keyword:
        q = q.filter(
            (RawPost.title.ilike(f"%{keyword}%")) | (RawPost.snippet.ilike(f"%{keyword}%"))
        )
    if date_from:
        q = q.filter(RawPost.source_created_date >= date_from)
    if date_to:
        q = q.filter(RawPost.source_created_date <= date_to)

    q = q.group_by("day").order_by("day")
    rows = q.all()
    session.close()
    return [{"date": str(r.day), "avg_score": round(r.avg_score, 3), "count": r.count} for r in rows]


@router.get("/topic-trends")
def topic_trends(
    project_id: int = Query(...),
    run_id: Optional[int] = Query(None),
    keyword: Optional[str] = Query(None),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
):
    """Daily topic mention percentages for the trends chart."""
    session = get_session()
    rid = _resolve_run_id(session, project_id, run_id)
    q = (
        session.query(
            func.date(RawPost.source_created_date).label("day"),
            Topic.name.label("topic"),
            func.count(PostTopic.id).label("count")
        )
        .join(PostTopic, PostTopic.raw_post_id == RawPost.id)
        .join(Topic, PostTopic.topic_id == Topic.id)
        .filter(Topic.project_id == project_id)
        .filter(RawPost.source_created_date.isnot(None))
    )
    q = _run_filter(q, rid, model=PostTopic)
    if keyword:
        q = q.filter(
            (RawPost.title.ilike(f"%{keyword}%")) | (RawPost.snippet.ilike(f"%{keyword}%"))
        )
    if date_from:
        q = q.filter(RawPost.source_created_date >= date_from)
    if date_to:
        q = q.filter(RawPost.source_created_date <= date_to)

    q = q.group_by("day", Topic.name).order_by("day")
    rows = q.all()
    session.close()

    # Organize by day with topic percentages
    from collections import defaultdict
    daily = defaultdict(lambda: {"total": 0, "topics": defaultdict(int)})
    for r in rows:
        day_key = str(r.day)
        daily[day_key]["total"] += r.count
        daily[day_key]["topics"][r.topic] += r.count

    result = []
    for day, data in sorted(daily.items()):
        entry = {"date": day}
        for topic, count in data["topics"].items():
            entry[topic] = round(count / data["total"] * 100, 1) if data["total"] else 0
        result.append(entry)

    return result


@router.get("/top-aspects")
def top_aspects(
    project_id: int = Query(...),
    run_id: Optional[int] = Query(None),
    stance: str = Query("negative", description="positive or negative"),
    limit: int = Query(10),
):
    """Top positive or negative aspects weighted by severity."""
    session = get_session()
    rid = _resolve_run_id(session, project_id, run_id)
    q = session.query(PostAnalysis).filter(PostAnalysis.project_id == project_id)
    q = _run_filter(q, rid)
    analyses = q.all()

    aspect_scores = {}
    for a in analyses:
        try:
            aspects = json_module.loads(a.aspects_json) if a.aspects_json else []
        except Exception:
            continue
        for asp in aspects:
            if asp.get("stance") == stance:
                cat = asp.get("category", "unknown")
                score = asp.get("severity", 3) * asp.get("confidence", 0.5)
                if cat not in aspect_scores:
                    aspect_scores[cat] = {"total_score": 0, "count": 0}
                aspect_scores[cat]["total_score"] += score
                aspect_scores[cat]["count"] += 1

    session.close()
    ranked = sorted(aspect_scores.items(), key=lambda x: x[1]["total_score"], reverse=True)[:limit]
    return [
        {"category": cat, "total_score": round(data["total_score"], 2), "count": data["count"]}
        for cat, data in ranked
    ]


@router.get("/heatmap")
def heatmap(
    project_id: int = Query(...),
    run_id: Optional[int] = Query(None),
    x_axis: str = Query("words", description="words, phrases, or topics"),
    y_axis: str = Query("topics", description="topics, sentiment, or subreddit"),
    metric: str = Query("count", description="count, percentage, or net_sentiment"),
    keyword: Optional[str] = Query(None),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
    source: Optional[str] = Query(None),
    limit: int = Query(15),
):
    """
    Heatmap data: crossing x_axis (words/phrases/topics) with y_axis (topics/sentiment/subreddit).
    metric: count (raw co-occurrence), percentage (% of y-row), net_sentiment ((pos-neg)/total).
    """
    session = get_session()
    rid = _resolve_run_id(session, project_id, run_id)

    # Optionally narrow to posts matching keyword/date/source
    allowed_post_ids = None
    if keyword or date_from or date_to or source:
        fq = session.query(RawPost.id)
        if keyword:
            fq = fq.filter((RawPost.title.ilike(f"%{keyword}%")) | (RawPost.snippet.ilike(f"%{keyword}%")))
        if date_from:
            fq = fq.filter(RawPost.source_created_date >= date_from)
        if date_to:
            fq = fq.filter(RawPost.source_created_date <= date_to)
        if source:
            fq = fq.filter(RawPost.source_type == source)
        allowed_post_ids = {r[0] for r in fq.all()}

    # Build lookup of post_id -> sentiment_label for net_sentiment metric
    sentiment_map = {}
    if metric == "net_sentiment":
        for pa in session.query(PostAnalysis.raw_post_id, PostAnalysis.sentiment_label) \
                .filter(PostAnalysis.project_id == project_id).all():
            sentiment_map[pa.raw_post_id] = pa.sentiment_label

    # Get x-axis values
    if x_axis == "words":
        x_items = [r[0] for r in session.query(Keyword.word)
                    .filter(Keyword.is_phrase == False, Keyword.word != "")
                    .group_by(Keyword.word)
                    .order_by(func.count(Keyword.id).desc())
                    .limit(limit).all()]
    elif x_axis == "phrases":
        x_items = [r[0] for r in session.query(Keyword.phrase)
                    .filter(Keyword.is_phrase == True, Keyword.phrase != "")
                    .group_by(Keyword.phrase)
                    .order_by(func.count(Keyword.id).desc())
                    .limit(limit).all()]
    else:  # topics
        x_items = [r[0] for r in session.query(Topic.name)
                    .filter(Topic.project_id == project_id)
                    .limit(limit).all()]

    # Get y-axis values
    if y_axis == "topics":
        y_items = [r[0] for r in session.query(Topic.name)
                    .filter(Topic.project_id == project_id)
                    .limit(limit).all()]
    elif y_axis == "sentiment":
        y_items = ["positive", "negative", "neutral", "mixed"]
    else:  # subreddit
        y_items = [r[0] for r in session.query(RawPost.subreddit)
                    .filter(RawPost.subreddit != "")
                    .group_by(RawPost.subreddit)
                    .order_by(func.count(RawPost.id).desc())
                    .limit(limit).all()]

    # Build matrix
    matrix = []
    for y_val in y_items:
        row = {"label": y_val}

        # Get post IDs matching the y-axis value
        if y_axis == "topics":
            y_topic = session.query(Topic).filter(
                Topic.project_id == project_id, Topic.name == y_val
            ).first()
            if y_topic:
                y_post_ids = {r[0] for r in session.query(PostTopic.raw_post_id)
                              .filter(PostTopic.topic_id == y_topic.id).all()}
            else:
                y_post_ids = set()
        elif y_axis == "sentiment":
            y_post_ids = {r[0] for r in session.query(PostAnalysis.raw_post_id)
                          .filter(PostAnalysis.project_id == project_id,
                                  PostAnalysis.sentiment_label == y_val).all()}
        else:  # subreddit
            y_post_ids = {r[0] for r in session.query(RawPost.id)
                          .filter(RawPost.subreddit == y_val).all()}

        y_total = len(y_post_ids) or 1  # avoid division by zero

        for x_val in x_items:
            if x_axis == "words":
                x_post_ids = {r[0] for r in session.query(Keyword.raw_post_id)
                              .filter(Keyword.word == x_val).all()}
            elif x_axis == "phrases":
                x_post_ids = {r[0] for r in session.query(Keyword.raw_post_id)
                              .filter(Keyword.phrase == x_val).all()}
            else:
                x_topic = session.query(Topic).filter(
                    Topic.project_id == project_id, Topic.name == x_val
                ).first()
                if x_topic:
                    x_post_ids = {r[0] for r in session.query(PostTopic.raw_post_id)
                                  .filter(PostTopic.topic_id == x_topic.id).all()}
                else:
                    x_post_ids = set()

            intersection = y_post_ids & x_post_ids
            if allowed_post_ids is not None:
                intersection = intersection & allowed_post_ids
            cnt = len(intersection)

            if metric == "percentage":
                row[x_val] = round(cnt / y_total * 100, 1)
            elif metric == "net_sentiment":
                pos = sum(1 for pid in intersection if sentiment_map.get(pid) == "positive")
                neg = sum(1 for pid in intersection if sentiment_map.get(pid) == "negative")
                row[x_val] = round((pos - neg) / cnt, 2) if cnt else 0
            else:
                row[x_val] = cnt

        matrix.append(row)

    session.close()
    return {"x_axis": x_items, "y_axis": y_items, "metric": metric, "matrix": matrix}


@router.get("/summaries")
def get_summaries_endpoint(
    project_id: int = Query(...),
    run_id: Optional[int] = Query(None),
):
    """Get hierarchical summaries for a project (scoped to run)."""
    from ...analysis.summarization import get_summaries
    session = get_session()
    rid = _resolve_run_id(session, project_id, run_id)
    session.close()
    return get_summaries(project_id, analysis_run_id=rid)


# -------------------------------------------------------
# New Phase 1 endpoints: per-topic sentiment, entities, intents, narratives, drill-down, posts-filtered
# -------------------------------------------------------

def _apply_common_filters(q, keyword=None, date_from=None, date_to=None):
    """Apply common keyword + date filters to a query that already has a RawPost join."""
    if keyword:
        q = q.filter(
            (RawPost.title.ilike(f"%{keyword}%")) | (RawPost.snippet.ilike(f"%{keyword}%"))
        )
    if date_from:
        q = q.filter(RawPost.source_created_date >= date_from)
    if date_to:
        q = q.filter(RawPost.source_created_date <= date_to)
    return q


def _topic_post_ids(session, project_id, topic_names_csv, run_id=None):
    """Get post IDs matching any of the given topic names (comma-separated). Returns None if no filter."""
    if not topic_names_csv:
        return None
    names = [n.strip() for n in topic_names_csv.split(",") if n.strip()]
    if not names:
        return None
    topic_ids = [t.id for t in session.query(Topic.id).filter(
        Topic.project_id == project_id, Topic.name.in_(names)).all()]
    if not topic_ids:
        return set()
    q = session.query(PostTopic.raw_post_id).filter(PostTopic.topic_id.in_(topic_ids))
    if run_id:
        q = q.filter(PostTopic.analysis_run_id == run_id)
    return {r[0] for r in q.all()}


@router.get("/sentiment-by-topic")
def sentiment_by_topic(
    project_id: int = Query(...),
    run_id: Optional[int] = Query(None),
    keyword: Optional[str] = Query(None),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
):
    """Per-topic sentiment breakdown."""
    session = get_session()
    rid = _resolve_run_id(session, project_id, run_id)

    q = (
        session.query(
            Topic.name,
            Topic.group_name,
            PostTopic.topic_sentiment,
            func.count(PostTopic.id).label("cnt"),
        )
        .join(PostTopic, PostTopic.topic_id == Topic.id)
        .join(RawPost, PostTopic.raw_post_id == RawPost.id)
        .filter(Topic.project_id == project_id)
    )
    q = _run_filter(q, rid, model=PostTopic)
    q = _apply_common_filters(q, keyword, date_from, date_to)
    q = q.group_by(Topic.name, Topic.group_name, PostTopic.topic_sentiment)
    rows = q.all()

    # Also fetch a sample rationale per topic
    rationale_q = (
        session.query(Topic.name, PostTopic.rationale)
        .join(PostTopic, PostTopic.topic_id == Topic.id)
        .filter(Topic.project_id == project_id, PostTopic.rationale != "")
        .limit(200)
    )
    rationale_rows = rationale_q.all()
    session.close()

    # Build rationale samples per topic (first match)
    rationale_map = {}
    for tname, rat in rationale_rows:
        if tname not in rationale_map:
            rationale_map[tname] = rat

    # Pivot into per-topic rows
    topics_data = {}
    for name, group, sent, cnt in rows:
        if name not in topics_data:
            topics_data[name] = {"topic": name, "topic_group": group or "",
                                 "positive": 0, "negative": 0, "neutral": 0, "mixed": 0, "mentions": 0,
                                 "rationale": rationale_map.get(name, "")}
        if sent in ("positive", "negative", "neutral", "mixed"):
            topics_data[name][sent] += cnt
        topics_data[name]["mentions"] += cnt

    result = []
    for td in topics_data.values():
        total = td["mentions"] or 1
        td["sentiment_index"] = round((td["positive"] - td["negative"]) / total, 3)
        result.append(td)

    result.sort(key=lambda x: x["mentions"], reverse=True)
    return result


@router.get("/sentiment-over-time-by-topic")
def sentiment_over_time_by_topic(
    project_id: int = Query(...),
    run_id: Optional[int] = Query(None),
    topic_name: str = Query(...),
    keyword: Optional[str] = Query(None),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
):
    """Stacked sentiment (pos/neu/neg) over time for a specific topic."""
    session = get_session()

    topic = session.query(Topic).filter(
        Topic.project_id == project_id, Topic.name == topic_name
    ).first()
    if not topic:
        session.close()
        return []

    q = (
        session.query(
            func.date(RawPost.source_created_date).label("day"),
            PostTopic.topic_sentiment,
            func.count(PostTopic.id).label("cnt"),
        )
        .join(PostTopic, PostTopic.raw_post_id == RawPost.id)
        .filter(PostTopic.topic_id == topic.id)
        .filter(RawPost.source_created_date.isnot(None))
    )
    q = _apply_common_filters(q, keyword, date_from, date_to)
    q = q.group_by("day", PostTopic.topic_sentiment).order_by("day")
    rows = q.all()
    session.close()

    from collections import defaultdict
    daily = defaultdict(lambda: {"positive": 0, "negative": 0, "neutral": 0, "mixed": 0, "total": 0})
    for day, sent, cnt in rows:
        d = str(day)
        if sent in ("positive", "negative", "neutral", "mixed"):
            daily[d][sent] += cnt
        daily[d]["total"] += cnt

    return [{"date": d, **vals} for d, vals in sorted(daily.items())]


@router.get("/entity-mentions")
def entity_mentions(
    project_id: int = Query(...),
    run_id: Optional[int] = Query(None),
    entity_type: Optional[str] = Query(None),
    keyword: Optional[str] = Query(None),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
    source: Optional[str] = Query(None),
    topic_names: Optional[str] = Query(None, description="Comma-separated topic names to filter by"),
    limit: int = Query(30),
):
    """Entity frequency, sentiment, and role breakdown."""
    session = get_session()
    rid = _resolve_run_id(session, project_id, run_id)
    q = session.query(
        PostEntity.entity_name,
        PostEntity.entity_type,
        PostEntity.role,
        PostEntity.sentiment_toward,
        func.count(PostEntity.id).label("cnt"),
        func.avg(PostEntity.sentiment_score).label("avg_score"),
    ).filter(PostEntity.project_id == project_id)
    q = _run_filter(q, rid, model=PostEntity)

    if entity_type:
        q = q.filter(PostEntity.entity_type == entity_type)

    if keyword or date_from or date_to or source:
        q = q.join(RawPost, PostEntity.raw_post_id == RawPost.id)
        q = _apply_common_filters(q, keyword, date_from, date_to)
        if source:
            q = q.filter(RawPost.source_type == source)

    topic_ids = _topic_post_ids(session, project_id, topic_names)
    if topic_ids is not None:
        q = q.filter(PostEntity.raw_post_id.in_(topic_ids) if len(topic_ids) > 0 else PostEntity.raw_post_id.in_([-1]))

    q = q.group_by(PostEntity.entity_name, PostEntity.entity_type,
                    PostEntity.role, PostEntity.sentiment_toward)
    rows = q.all()
    session.close()

    # Aggregate by entity name
    entities = {}
    for name, etype, role, sent, cnt, avg_s in rows:
        if name not in entities:
            entities[name] = {"entity_name": name, "entity_type": etype, "role": role,
                              "mention_count": 0, "positive": 0, "negative": 0, "neutral": 0, "mixed": 0,
                              "avg_sentiment": 0.0, "_scores": []}
        entities[name]["mention_count"] += cnt
        if sent in ("positive", "negative", "neutral", "mixed"):
            entities[name][sent] += cnt
        entities[name]["_scores"].append((avg_s or 0.0, cnt))

    result = []
    for ent in entities.values():
        total_w = sum(c for _, c in ent["_scores"]) or 1
        ent["avg_sentiment"] = round(sum(s * c for s, c in ent["_scores"]) / total_w, 3)
        del ent["_scores"]
        ent["net_sentiment"] = round((ent["positive"] - ent["negative"]) / (ent["mention_count"] or 1), 3)
        result.append(ent)

    result.sort(key=lambda x: x["mention_count"], reverse=True)
    return result[:limit]


@router.get("/intent-distribution")
def intent_distribution(
    project_id: int = Query(...),
    run_id: Optional[int] = Query(None),
    keyword: Optional[str] = Query(None),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
    topic_names: Optional[str] = Query(None),
):
    """Distribution of post intents."""
    session = get_session()
    rid = _resolve_run_id(session, project_id, run_id)
    q = (
        session.query(
            PostAnalysis.intent,
            func.count(PostAnalysis.id).label("cnt"),
        )
        .filter(PostAnalysis.project_id == project_id)
        .filter(PostAnalysis.intent != "")
    )
    q = _run_filter(q, rid)
    if keyword or date_from or date_to:
        q = q.join(RawPost, PostAnalysis.raw_post_id == RawPost.id)
        q = _apply_common_filters(q, keyword, date_from, date_to)
    t_ids = _topic_post_ids(session, project_id, topic_names)
    if t_ids is not None:
        q = q.filter(PostAnalysis.raw_post_id.in_(t_ids) if len(t_ids) > 0 else PostAnalysis.raw_post_id.in_([-1]))
    q = q.group_by(PostAnalysis.intent)
    rows = q.all()
    total = sum(r.cnt for r in rows) or 1
    session.close()
    return [{"intent": r.intent, "count": r.cnt,
             "percentage": round(r.cnt / total * 100, 1)} for r in rows]


@router.get("/narrative-themes")
def narrative_themes(
    project_id: int = Query(...),
    run_id: Optional[int] = Query(None),
    keyword: Optional[str] = Query(None),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
    source: Optional[str] = Query(None),
    topic_names: Optional[str] = Query(None),
    limit: int = Query(30),
):
    """Frequency of narrative tags across all posts."""
    session = get_session()
    rid = _resolve_run_id(session, project_id, run_id)
    q = session.query(PostAnalysis.narrative_tags_json).filter(
        PostAnalysis.project_id == project_id,
        PostAnalysis.narrative_tags_json != "[]",
    )
    q = _run_filter(q, rid)
    if keyword or date_from or date_to or source:
        q = q.join(RawPost, PostAnalysis.raw_post_id == RawPost.id)
        q = _apply_common_filters(q, keyword, date_from, date_to)
        if source:
            q = q.filter(RawPost.source_type == source)
    t_ids = _topic_post_ids(session, project_id, topic_names)
    if t_ids is not None:
        q = q.filter(PostAnalysis.raw_post_id.in_(t_ids) if len(t_ids) > 0 else PostAnalysis.raw_post_id.in_([-1]))
    analyses = q.all()
    session.close()

    tag_counts = {}
    for (tags_json,) in analyses:
        try:
            tags = json_module.loads(tags_json) if tags_json else []
        except Exception:
            continue
        for tag in tags:
            tag_counts[tag] = tag_counts.get(tag, 0) + 1

    ranked = sorted(tag_counts.items(), key=lambda x: x[1], reverse=True)[:limit]
    return [{"tag": tag, "count": cnt} for tag, cnt in ranked]


@router.get("/claims")
def claims_explorer(
    project_id: int = Query(...),
    run_id: Optional[int] = Query(None),
    claim_type: Optional[str] = Query(None),
    keyword: Optional[str] = Query(None),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
    source: Optional[str] = Query(None),
    topic_names: Optional[str] = Query(None),
    limit: int = Query(50),
):
    """Extracted key claims from posts."""
    session = get_session()
    rid = _resolve_run_id(session, project_id, run_id)
    q = (
        session.query(PostAnalysis, RawPost)
        .join(RawPost, PostAnalysis.raw_post_id == RawPost.id)
        .filter(PostAnalysis.project_id == project_id)
        .filter(PostAnalysis.key_claims_json != "[]")
    )
    q = _run_filter(q, rid)
    if keyword or date_from or date_to:
        q = _apply_common_filters(q, keyword, date_from, date_to)
    if source:
        q = q.filter(RawPost.source_type == source)
    t_ids = _topic_post_ids(session, project_id, topic_names)
    if t_ids is not None:
        q = q.filter(PostAnalysis.raw_post_id.in_(t_ids) if len(t_ids) > 0 else PostAnalysis.raw_post_id.in_([-1]))
    analyses = q.all()

    results = []
    for pa, rp in analyses:
        try:
            claims = json_module.loads(pa.key_claims_json) if pa.key_claims_json else []
        except Exception:
            continue
        for cl in claims:
            if claim_type and cl.get("type") != claim_type:
                continue
            results.append({
                "claim": cl.get("claim", ""),
                "type": cl.get("type", ""),
                "verifiable": cl.get("verifiable", False),
                "post_id": rp.id,
                "source": rp.title or "",
                "sentiment": pa.sentiment_label or "",
                "score": pa.sentiment_score,
                "post_date": str(rp.source_created_date) if rp.source_created_date else "",
            })

    session.close()
    return results[:limit]


@router.get("/comention-drilldown")
def comention_drilldown(
    project_id: int = Query(...),
    run_id: Optional[int] = Query(None),
    layer_type: str = Query("words", description="words, phrases, or topics"),
    parent_filters: Optional[str] = Query(None, description="JSON array of {type, value} filters from parent layers"),
    limit: int = Query(30),
    min_count: int = Query(5),
):
    """
    Hierarchical co-mention drill-down. Each call returns child items that co-occur
    with all parent filters applied. Used for the 4-layer cascading tree.
    """
    session = get_session()

    # Start with all post IDs, then narrow by parent filters
    base_post_ids = None
    if parent_filters:
        try:
            filters = json_module.loads(parent_filters)
        except Exception:
            filters = []
        for f in filters:
            ftype = f.get("type", "")
            fval = f.get("value", "")
            if ftype == "words":
                ids = {r[0] for r in session.query(Keyword.raw_post_id).filter(Keyword.word == fval).all()}
            elif ftype == "phrases":
                ids = {r[0] for r in session.query(Keyword.raw_post_id).filter(Keyword.phrase == fval).all()}
            elif ftype == "topics":
                topic = session.query(Topic).filter(Topic.project_id == project_id, Topic.name == fval).first()
                ids = {r[0] for r in session.query(PostTopic.raw_post_id).filter(PostTopic.topic_id == topic.id).all()} if topic else set()
            else:
                continue
            base_post_ids = ids if base_post_ids is None else base_post_ids & ids

    # Now get child items of the requested type
    if layer_type == "words":
        q = session.query(Keyword.word, func.count(Keyword.id).label("cnt")) \
            .filter(Keyword.is_phrase == False, Keyword.word != "")
        if base_post_ids is not None:
            q = q.filter(Keyword.raw_post_id.in_(base_post_ids))
        q = q.group_by(Keyword.word).having(func.count(Keyword.id) >= min_count) \
            .order_by(func.count(Keyword.id).desc()).limit(limit)
        items = [{"value": r[0], "count": r[1], "type": "words"} for r in q.all()]
    elif layer_type == "phrases":
        q = session.query(Keyword.phrase, func.count(Keyword.id).label("cnt")) \
            .filter(Keyword.is_phrase == True, Keyword.phrase != "")
        if base_post_ids is not None:
            q = q.filter(Keyword.raw_post_id.in_(base_post_ids))
        q = q.group_by(Keyword.phrase).having(func.count(Keyword.id) >= min_count) \
            .order_by(func.count(Keyword.id).desc()).limit(limit)
        items = [{"value": r[0], "count": r[1], "type": "phrases"} for r in q.all()]
    else:  # topics
        q = session.query(Topic.name, Topic.group_name, func.count(PostTopic.id).label("cnt")) \
            .join(PostTopic, PostTopic.topic_id == Topic.id) \
            .filter(Topic.project_id == project_id)
        if base_post_ids is not None:
            q = q.filter(PostTopic.raw_post_id.in_(base_post_ids))
        q = q.group_by(Topic.name, Topic.group_name).having(func.count(PostTopic.id) >= min_count) \
            .order_by(func.count(PostTopic.id).desc()).limit(limit)
        items = [{"value": r[0], "group": r[1], "count": r[2], "type": "topics"} for r in q.all()]

    session.close()
    return items


@router.get("/posts-filtered")
def posts_filtered(
    project_id: int = Query(...),
    run_id: Optional[int] = Query(None),
    keyword: Optional[str] = Query(None),
    topic_name: Optional[str] = Query(None),
    entity_name: Optional[str] = Query(None),
    sentiment: Optional[str] = Query(None),
    intent: Optional[str] = Query(None),
    narrative_tag: Optional[str] = Query(None),
    word: Optional[str] = Query(None),
    phrase: Optional[str] = Query(None),
    subreddit: Optional[str] = Query(None),
    source: Optional[str] = Query(None),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
):
    """
    Universal filtered post list — powers click-through from any chart element.
    Every filter is optional; combine them to narrow down.
    """
    session = get_session()
    rid = _resolve_run_id(session, project_id, run_id)
    q = (
        session.query(RawPost, PostAnalysis)
        .outerjoin(PostAnalysis, (PostAnalysis.raw_post_id == RawPost.id) & (PostAnalysis.project_id == project_id))
    )
    if rid:
        q = q.filter((PostAnalysis.analysis_run_id == rid) | (PostAnalysis.id.is_(None)))

    # Keyword text search
    if keyword:
        q = q.filter(
            (RawPost.title.ilike(f"%{keyword}%")) | (RawPost.snippet.ilike(f"%{keyword}%"))
        )
    if date_from:
        q = q.filter(RawPost.source_created_date >= date_from)
    if date_to:
        q = q.filter(RawPost.source_created_date <= date_to)
    if subreddit:
        q = q.filter(RawPost.subreddit == subreddit)
    if source:
        q = q.filter(RawPost.source_type == source)

    # Sentiment / intent filters
    if sentiment:
        q = q.filter(PostAnalysis.sentiment_label == sentiment)
    if intent:
        q = q.filter(PostAnalysis.intent == intent)

    # Narrative tag (JSON contains)
    if narrative_tag:
        q = q.filter(PostAnalysis.narrative_tags_json.contains(f'"{narrative_tag}"'))

    # Topic filter
    if topic_name:
        topic = session.query(Topic).filter(
            Topic.project_id == project_id, Topic.name == topic_name
        ).first()
        if topic:
            topic_post_ids = {r[0] for r in session.query(PostTopic.raw_post_id)
                              .filter(PostTopic.topic_id == topic.id).all()}
            q = q.filter(RawPost.id.in_(topic_post_ids))

    # Entity filter
    if entity_name:
        ent_post_ids = {r[0] for r in session.query(PostEntity.raw_post_id)
                        .filter(PostEntity.project_id == project_id,
                                PostEntity.entity_name == entity_name).all()}
        q = q.filter(RawPost.id.in_(ent_post_ids))

    # Word / phrase filter
    if word:
        kw_ids = {r[0] for r in session.query(Keyword.raw_post_id).filter(Keyword.word == word).all()}
        q = q.filter(RawPost.id.in_(kw_ids))
    if phrase:
        kp_ids = {r[0] for r in session.query(Keyword.raw_post_id).filter(Keyword.phrase == phrase).all()}
        q = q.filter(RawPost.id.in_(kp_ids))

    total = q.count()
    offset = (page - 1) * page_size
    results = q.order_by(RawPost.source_created_date.desc()).offset(offset).limit(page_size).all()
    session.close()

    posts = []
    for rp, pa in results:
        post_data = {
            "id": rp.id,
            "title": rp.title,
            "snippet": rp.snippet,
            "author": rp.author,
            "subreddit": rp.subreddit,
            "source_url": rp.source_url,
            "source_type": rp.source_type,
            "score": rp.score,
            "num_comments": rp.num_comments,
            "date": str(rp.source_created_date) if rp.source_created_date else "",
        }
        if pa:
            post_data.update({
                "sentiment_label": pa.sentiment_label,
                "sentiment_score": pa.sentiment_score,
                "summary": pa.summary,
                "intent": pa.intent,
                "audience_type": pa.audience_type,
                "impact_score": pa.impact_score,
                "narrative_tags": json_module.loads(pa.narrative_tags_json) if pa.narrative_tags_json else [],
            })
        posts.append(post_data)

    return {"total": total, "page": page, "page_size": page_size, "posts": posts}


@router.get("/period-comparison")
def period_comparison(
    project_id: int = Query(...),
    run_id: Optional[int] = Query(None),
    period_a_from: str = Query(...),
    period_a_to: str = Query(...),
    period_b_from: str = Query(...),
    period_b_to: str = Query(...),
    dimension: str = Query("keywords", description="keywords, topics, entities, or sentiment"),
    limit: int = Query(20),
):
    """
    Period-over-period comparison. Compares two date ranges across a chosen dimension.
    Returns items with counts/scores for each period and the delta.
    """
    session = get_session()
    try:
        def _post_ids_in_range(date_from, date_to):
            return {r[0] for r in session.query(RawPost.id)
                    .filter(RawPost.source_created_date >= date_from,
                            RawPost.source_created_date <= date_to).all()}

        ids_a = _post_ids_in_range(period_a_from, period_a_to)
        ids_b = _post_ids_in_range(period_b_from, period_b_to)

        def _in_ids(column, ids):
            """Safe IN filter that returns no rows when ids is empty."""
            if len(ids) == 0:
                return column.in_([-1])  # guaranteed no match
            return column.in_(ids)

        results = []

        if dimension == "keywords":
            for label, ids in [("a", ids_a), ("b", ids_b)]:
                rows = session.query(Keyword.word, func.count(Keyword.id).label("cnt")) \
                    .filter(Keyword.is_phrase == False, Keyword.word != "",
                            _in_ids(Keyword.raw_post_id, ids)) \
                    .group_by(Keyword.word).order_by(func.count(Keyword.id).desc()).limit(limit * 2).all()
                for r in rows:
                    item = next((x for x in results if x["name"] == r.word), None)
                    if not item:
                        item = {"name": r.word, "count_a": 0, "count_b": 0}
                        results.append(item)
                    item[f"count_{label}"] = r.cnt

        elif dimension == "topics":
            topics = session.query(Topic).filter_by(project_id=project_id).all()
            for t in topics:
                pt_a = session.query(func.count(PostTopic.id)).filter(
                    PostTopic.topic_id == t.id, _in_ids(PostTopic.raw_post_id, ids_a)).scalar() or 0
                pt_b = session.query(func.count(PostTopic.id)).filter(
                    PostTopic.topic_id == t.id, _in_ids(PostTopic.raw_post_id, ids_b)).scalar() or 0
                results.append({"name": t.name, "count_a": pt_a, "count_b": pt_b})

        elif dimension == "entities":
            for label, ids in [("a", ids_a), ("b", ids_b)]:
                rows = session.query(PostEntity.entity_name, func.count(PostEntity.id).label("cnt")) \
                    .filter(PostEntity.project_id == project_id,
                            _in_ids(PostEntity.raw_post_id, ids)) \
                    .group_by(PostEntity.entity_name).order_by(func.count(PostEntity.id).desc()).limit(limit * 2).all()
                for r in rows:
                    item = next((x for x in results if x["name"] == r.entity_name), None)
                    if not item:
                        item = {"name": r.entity_name, "count_a": 0, "count_b": 0}
                        results.append(item)
                    item[f"count_{label}"] = r.cnt

        elif dimension == "sentiment":
            for label_name in ["positive", "negative", "neutral", "mixed"]:
                cnt_a = session.query(func.count(PostAnalysis.id)).filter(
                    PostAnalysis.project_id == project_id, PostAnalysis.sentiment_label == label_name,
                    _in_ids(PostAnalysis.raw_post_id, ids_a)).scalar() or 0
                cnt_b = session.query(func.count(PostAnalysis.id)).filter(
                    PostAnalysis.project_id == project_id, PostAnalysis.sentiment_label == label_name,
                    _in_ids(PostAnalysis.raw_post_id, ids_b)).scalar() or 0
                results.append({"name": label_name, "count_a": cnt_a, "count_b": cnt_b})

        # Compute deltas
        for item in results:
            a, b = item["count_a"], item["count_b"]
            item["delta"] = b - a
            item["pct_change"] = round((b - a) / a * 100, 1) if a > 0 else (100.0 if b > 0 else 0.0)

        # Sort by absolute delta
        results.sort(key=lambda x: abs(x["delta"]), reverse=True)
        return {"period_a": f"{period_a_from} to {period_a_to}",
                "period_b": f"{period_b_from} to {period_b_to}",
                "dimension": dimension, "items": results[:limit]}
    finally:
        session.close()
