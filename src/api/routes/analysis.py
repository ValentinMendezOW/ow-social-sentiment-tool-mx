"""
Analysis routes — Trends, Sentiment, Co-Mention, Heatmap, Entities, Intents, Narratives.
"""
import json as json_module
from collections import defaultdict
from typing import Optional
from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import func
from ...db.models import (
    get_session, RawPost, PostAnalysis, PostTopic, Topic, Keyword, PostEntity, AnalysisRun,
    ThreadAnalysisResult,
)

router = APIRouter()


def _safe_parse_result(raw_json: str | None, fallback=None):
    """Parse result_json, always returning a dict (or fallback). Tolerates list/None.
    Also sanitises 'items' lists: strips non-dict entries and replaces None with []."""
    if fallback is None:
        fallback = {}
    if not raw_json:
        return fallback
    try:
        parsed = json_module.loads(raw_json)
    except Exception:
        return fallback
    if not isinstance(parsed, dict):
        return fallback
    # Sanitise items arrays — some LLM responses have None or string entries
    for key in ("items", "comparisons", "dimensions", "flagged_comments"):
        val = parsed.get(key)
        if val is None:
            parsed[key] = []
        elif isinstance(val, list):
            parsed[key] = [v for v in val if isinstance(v, dict)]
    return parsed


def _discover_entities_from_data(session, run_id: int) -> list[str]:
    """Discover entity names from entity_sentiment results for a run.

    Returns a sorted list of all entities found in the actual analysis data.
    Used as a fallback when no target_company/competitors are configured on the project.
    """
    rows = session.query(ThreadAnalysisResult.result_json).filter_by(
        analysis_run_id=run_id, analysis_type="entity_sentiment"
    ).filter(
        (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == ""),
        ThreadAnalysisResult.result_json.isnot(None),
    ).all()
    entities: set[str] = set()
    for (rj,) in rows:
        result = _safe_parse_result(rj)
        if not result:
            continue
        for it in result.get("items") or []:
            ent = it.get("entity", "")
            if ent:
                entities.add(ent)
    return sorted(entities)


def _build_entity_list_from_project(project) -> list[str]:
    """Build an ordered entity list from project config (target first, then competitors).

    Returns an empty list if no entities are configured.
    """
    entities: list[str] = []
    if project:
        tc = (project.target_company or "").strip()
        if tc:
            entities.append(tc)
        for c in (project.get_competitors() if project else []):
            if c and c not in entities:
                entities.append(c)
    return entities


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


def _post_ids_for_run(session, run_id: Optional[int]) -> set[int] | None:
    """Return raw post ids represented in a run, or None when no run is scoped."""
    if not run_id:
        return None
    post_ids = {
        r[0] for r in session.query(PostAnalysis.raw_post_id)
        .filter(PostAnalysis.analysis_run_id == run_id)
        .all()
        if r[0]
    }
    post_ids.update(
        r[0] for r in session.query(ThreadAnalysisResult.raw_post_id)
        .filter(ThreadAnalysisResult.analysis_run_id == run_id)
        .all()
        if r[0]
    )
    return post_ids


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


@router.get("/pipeline-heatmap")
def pipeline_heatmap(
    run_id: int = Query(...),
    x_mode: str = Query("consolidated_tags", description="consolidated_tags|topics|phrases|words"),
    metric: str = Query("avg_score", description="avg_score|count|net_sentiment"),
    entities: str = Query("", description="Comma-separated entity filter (empty = all)"),
    source_level: str = Query("all", description="thread|post|comment|all"),
    limit: int = Query(20),
):
    """Pipeline-based heatmap: entity × topic/keyword, using LLM sentiment data.

    X-axis items come from topic_tagging (consolidated or raw tags) or Keyword table.
    Y-axis is always entities. Cell values are LLM entity_sentiment scores.
    """
    session = get_session()
    try:
        from ...db.models import Project
        # Determine run's project for entity list
        run = session.query(AnalysisRun).get(run_id)
        if not run:
            return {"x_axis": [], "y_axis": [], "matrix": [], "metric": metric}
        project = session.query(Project).get(run.project_id)

        # Build entity list
        entity_filter = [e.strip() for e in entities.split(",") if e.strip()] if entities else []
        all_configured = _build_entity_list_from_project(project)
        entity_list = entity_filter if entity_filter else all_configured
        # entity_list may be empty; if so, discover from data below

        level_filter = "thread" if source_level == "post" else source_level

        # Step 1: entity sentiment lookup  url → entity → [scores]
        es_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="entity_sentiment"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()

        url_entity = defaultdict(lambda: defaultdict(list))
        discovered_entities: set[str] = set()
        for row in es_rows:
            result = _safe_parse_result(row.result_json)
            if not result: continue
            for it in result.get("items") or []:
                ent = it.get("entity", "")
                if not ent:
                    continue
                if entity_list and ent not in entity_list:
                    continue
                st = it.get("source_type", "")
                if source_level != "all" and st != level_filter:
                    continue
                score = it.get("score")
                if score is not None:
                    url_entity[row.source_url][ent].append(score)
                    discovered_entities.add(ent)

        # Resolve final entity list: use configured order when available,
        # otherwise use entities discovered from data.
        if not entity_list:
            entity_list = sorted(discovered_entities)

        # Step 2: build x-axis labels per URL
        use_consolidated = x_mode == "consolidated_tags"
        if x_mode in ("consolidated_tags", "topics"):
            tt_rows = session.query(ThreadAnalysisResult).filter_by(
                analysis_run_id=run_id, analysis_type="topic_tagging"
            ).filter(
                (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
            ).all()
            url_labels = defaultdict(set)
            for row in tt_rows:
                result = _safe_parse_result(row.result_json)
                if not result: continue
                for it in result.get("items") or []:
                    tag = (it.get("consolidated_tag") if use_consolidated else None) or it.get("tag", "")
                    if tag:
                        url_labels[row.source_url].add(tag)
                for fc in result.get("flagged_comments") or []:
                    topics = (fc.get("consolidated_topics") if use_consolidated else None) or fc.get("topics", [])
                    for t in topics:
                        url_labels[row.source_url].add(t)
        else:
            # phrases or words from Keyword table
            is_phrase = x_mode == "phrases"
            url_labels = defaultdict(set)
            # Get post IDs from ThreadAnalysisResult source_urls
            all_urls = set(url_entity.keys())
            # Map URLs → RawPost IDs
            if all_urls:
                rp_rows = session.query(RawPost.id, RawPost.source_url).filter(
                    RawPost.source_url.in_(list(all_urls))
                ).all()
                url_to_pid = defaultdict(set)
                pid_to_url = {}
                for pid, surl in rp_rows:
                    url_to_pid[surl].add(pid)
                    pid_to_url[pid] = surl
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
                                url_labels[surl].add(phrase)
                    else:
                        kw_rows = session.query(Keyword.raw_post_id, Keyword.word).filter(
                            Keyword.is_phrase == False, Keyword.word != "",
                            Keyword.raw_post_id.in_(list(all_pids)),
                            Keyword.tfidf_score > 0,
                        ).all()
                        for pid, word in kw_rows:
                            surl = pid_to_url.get(pid)
                            if surl:
                                url_labels[surl].add(word)

        # Step 3: aggregate cells  (label, entity) → [scores]
        cell_scores = defaultdict(lambda: defaultdict(list))
        label_counts = defaultdict(int)
        for url, ent_data in url_entity.items():
            labels = url_labels.get(url, set())
            if not labels:
                continue
            for label in labels:
                label_counts[label] += 1
                for ent, scores in ent_data.items():
                    cell_scores[label][ent].extend(scores)

        # Pick top N labels by total mention count
        top_labels = sorted(label_counts.keys(), key=lambda l: -label_counts[l])[:limit]

        # Build response
        matrix = []
        count_matrix = []
        for ent in entity_list:
            row = {}
            crow = {}
            for label in top_labels:
                scores = cell_scores[label].get(ent, [])
                crow[label] = len(scores)
                if not scores:
                    row[label] = 0
                    continue
                if metric == "avg_score":
                    row[label] = round(sum(scores) / len(scores), 2)
                elif metric == "count":
                    row[label] = len(scores)
                elif metric == "net_sentiment":
                    pos = sum(1 for s in scores if s > 0)
                    neg = sum(1 for s in scores if s < 0)
                    row[label] = round((pos - neg) / len(scores), 2)
                else:
                    row[label] = len(scores)
            matrix.append(row)
            count_matrix.append(crow)

        return {
            "x_axis": top_labels,
            "y_axis": entity_list,
            "matrix": matrix,
            "count_matrix": count_matrix,
            "metric": metric,
        }
    finally:
        session.close()


# ---------- Heatmap Cell Insights (entity × topic) ----------

def _heatmap_cell_key(entity: str, topic: str) -> str:
    """Canonical cache key for a heatmap cell insight."""
    return f"{entity}|||{topic}"


def _heatmap_cache_filename(source_level: str = "all") -> str:
    suffix = f"_{source_level}" if source_level != "all" else ""
    return f"heatmap_cell_insights{suffix}.json"


def _load_heatmap_cell_cache(run_id: int, source_level: str = "all") -> dict:
    path = DATA_DIR / "logs" / "meta_analysis" / str(run_id) / _heatmap_cache_filename(source_level)
    if not path.exists():
        return {}
    try:
        items = json_module.loads(path.read_text(encoding="utf-8"))
        return {it["key"]: it for it in items}
    except Exception:
        return {}


def _save_heatmap_cell_cache(run_id: int, cache: dict, source_level: str = "all"):
    path = DATA_DIR / "logs" / "meta_analysis" / str(run_id) / _heatmap_cache_filename(source_level)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json_module.dumps(list(cache.values()), ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


@router.get("/heatmap-cell-insight")
def get_heatmap_cell_insight(
    run_id: int = Query(...),
    entity: str = Query(""),
    topic: str = Query(""),
    source_level: str = Query("all"),
):
    """Read a cached heatmap cell insight."""
    cache = _load_heatmap_cell_cache(run_id, source_level)
    if entity and topic:
        key = _heatmap_cell_key(entity, topic)
        item = cache.get(key)
        return {"insight": item}
    # Return all
    return {"insights": list(cache.values())}


@router.post("/heatmap-cell-insight")
def generate_heatmap_cell_insight(body: dict):
    """Generate (or return cached) an AI insight for a single heatmap cell.

    Body: { run_id, project_id, entity, topic, x_mode?, model?, force? }
    """
    from ..routes.jobs import _get_model_map
    from ...llm.gpt_tools import get_client, run_gpt

    run_id = body.get("run_id")
    project_id = body.get("project_id", 1)
    entity = body.get("entity", "")
    topic = body.get("topic", "")
    x_mode = body.get("x_mode", "consolidated_tags")
    model_name = body.get("model", "gpt-5.4-mini")
    force = body.get("force", False)

    if not run_id or not entity or not topic:
        raise HTTPException(400, "run_id, entity, and topic are required")

    key = _heatmap_cell_key(entity, topic)
    cache = _load_heatmap_cell_cache(run_id)
    if not force and key in cache:
        return {**cache[key], "cached": True}

    session = get_session()
    try:
        # Collect entity_sentiment scores for this entity
        es_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="entity_sentiment"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()

        url_scores = {}
        for row in es_rows:
            result = _safe_parse_result(row.result_json)
            if not result: continue
            for it in result.get("items") or []:
                if it.get("entity", "") == entity:
                    sc = it.get("score")
                    if sc is not None:
                        url_scores.setdefault(row.source_url, []).append({
                            "score": sc,
                            "evidence": it.get("evidence", "")[:300],
                            "source_type": it.get("source_type", ""),
                        })

        # Filter to URLs that have the target topic
        use_consolidated = x_mode == "consolidated_tags"
        if x_mode in ("consolidated_tags", "topics"):
            tt_rows = session.query(ThreadAnalysisResult).filter_by(
                analysis_run_id=run_id, analysis_type="topic_tagging"
            ).filter(
                (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
            ).all()
            topic_urls = set()
            for row in tt_rows:
                res = _safe_parse_result(row.result_json)
                if not res: continue
                for it in res.get("items") or []:
                    tag = (it.get("consolidated_tag") if use_consolidated else None) or it.get("tag", "")
                    if tag == topic:
                        topic_urls.add(row.source_url)
                for fc in res.get("flagged_comments") or []:
                    topics = (fc.get("consolidated_topics") if use_consolidated else None) or fc.get("topics", [])
                    if topic in topics:
                        topic_urls.add(row.source_url)
        else:
            is_phrase = x_mode == "phrases"
            all_urls = set(url_scores.keys())
            topic_urls = set()
            if all_urls:
                rp_rows = session.query(RawPost.id, RawPost.source_url).filter(
                    RawPost.source_url.in_(list(all_urls))
                ).all()
                pid_to_url = {pid: surl for pid, surl in rp_rows}
                all_pids = set(pid_to_url.keys())
                if all_pids:
                    if is_phrase:
                        kw_rows = session.query(Keyword.raw_post_id, Keyword.phrase).filter(
                            Keyword.is_phrase == True, Keyword.phrase == topic,
                            Keyword.raw_post_id.in_(list(all_pids)),
                        ).all()
                    else:
                        kw_rows = session.query(Keyword.raw_post_id, Keyword.word).filter(
                            Keyword.is_phrase == False, Keyword.word == topic,
                            Keyword.raw_post_id.in_(list(all_pids)),
                        ).all()
                    for pid, _ in kw_rows:
                        surl = pid_to_url.get(pid)
                        if surl:
                            topic_urls.add(surl)

        # Intersect: URLs that have both entity scores and the topic
        matching_urls = set(url_scores.keys()) & topic_urls
        if not matching_urls:
            return {"key": key, "entity": entity, "topic": topic, "insight": None, "post_count": 0, "error": "No matching posts"}

        # Gather evidence
        evidence = []
        for url in matching_urls:
            url_id = url.rstrip("/").split("/")[-1]
            for item in url_scores[url]:
                evidence.append({
                    "score": item["score"],
                    "evidence": item["evidence"],
                    "url_id": url_id,
                })

        pos_count = sum(1 for e in evidence if e["score"] > 0)
        neg_count = sum(1 for e in evidence if e["score"] < 0)
        neu_count = len(evidence) - pos_count - neg_count

        # Build LLM prompt
        sample = evidence[:60]
        lines = "\n".join(
            f"[{e['score']:+.1f}] [post:{e['url_id']}] {e['evidence']}"
            for e in sample
        )

        model_map = _get_model_map()
        api_cfg = model_map.get(model_name, model_map.get("gpt-5.4-mini"))
        client = get_client(api_cfg)
        deployment = api_cfg["deployment"]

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

        user_msg = (
            f"Entity: {entity} | Topic: {topic}\n"
            f"Stats: {pos_count} positive, {neg_count} negative, {neu_count} neutral (n={len(evidence)})\n\n"
            f"Evidence:\n{lines}"
        )

        raw = run_gpt(client, deployment, [
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": user_msg},
        ], response_type="json", max_tokens=600)

        from ...llm.gpt_tools import parse_json_string
        parsed = {}
        if isinstance(raw, dict):
            parsed = raw
        elif isinstance(raw, str) and raw.strip():
            parsed = parse_json_string(raw, client, deployment) or {}
            if not isinstance(parsed, dict):
                parsed = {}

        import datetime as _dt
        result = {
            "key": key,
            "entity": entity,
            "topic": topic,
            "post_count": len(matching_urls),
            "evidence_count": len(evidence),
            "positive": pos_count,
            "negative": neg_count,
            "neutral": neu_count,
            "positive_drivers": parsed.get("positive_drivers", ""),
            "negative_drivers": parsed.get("negative_drivers", ""),
            "pattern": parsed.get("pattern", ""),
            "key_quotes": parsed.get("key_quotes", []),
            "model": model_name,
            "created_at": _dt.datetime.utcnow().isoformat(),
        }

        cache[key] = result
        _save_heatmap_cell_cache(run_id, cache)
        return {**result, "cached": False}
    finally:
        session.close()


from pydantic import BaseModel as _BaseModelHM


class HeatmapCellChatRequest(_BaseModelHM):
    project_id: int
    run_id: int
    entity: str
    topic: str
    x_mode: str = "consolidated_tags"
    question: str
    tag_ids: list[int] | None = None
    request_quotes: bool = False
    model: str = "gpt-5.4-mini"


@router.post("/heatmap-cell-chat")
def heatmap_cell_chat(req: HeatmapCellChatRequest):
    """AI Q&A scoped to a specific heatmap cell (entity × topic).

    Collects entity_sentiment evidence intersected with topic occurrences,
    optionally enriched with full thread text, and sends to LLM.
    """
    from ..routes.jobs import _get_model_map
    from ...llm.gpt_tools import get_client, run_gpt
    from ...db.models import DimensionCellChat
    import re as _re

    model_map = _get_model_map()
    api_cfg = model_map.get(req.model, model_map.get("gpt-5.4-mini"))
    client = get_client(api_cfg)
    model_name = api_cfg["deployment"]

    session = get_session()
    try:
        # ---- Collect entity_sentiment scores for this entity ----
        es_q = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=req.run_id, analysis_type="entity_sentiment"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == ""),
            ThreadAnalysisResult.result_json.isnot(None),
        )
        # Tag pre-filter
        tag_post_ids = _get_tag_filtered_post_ids(session, req.project_id, req.tag_ids)
        tag_names = _get_tag_names(session, req.project_id, req.tag_ids) if req.tag_ids else []
        if tag_post_ids is not None:
            es_q = es_q.filter(ThreadAnalysisResult.raw_post_id.in_(tag_post_ids))
        es_rows = es_q.all()

        url_scores = {}
        for row in es_rows:
            result = _safe_parse_result(row.result_json)
            if not result:
                continue
            for it in result.get("items") or []:
                if it.get("entity", "") == req.entity:
                    sc = it.get("score")
                    if sc is not None:
                        url_scores.setdefault(row.source_url, []).append({
                            "score": sc,
                            "evidence": it.get("evidence", "")[:300],
                            "source_type": it.get("source_type", ""),
                        })

        # ---- Find URLs matching the target topic ----
        use_consolidated = req.x_mode == "consolidated_tags"
        if req.x_mode in ("consolidated_tags", "topics"):
            tt_q = session.query(ThreadAnalysisResult).filter_by(
                analysis_run_id=req.run_id, analysis_type="topic_tagging"
            ).filter(
                (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
            )
            if tag_post_ids is not None:
                tt_q = tt_q.filter(ThreadAnalysisResult.raw_post_id.in_(tag_post_ids))
            tt_rows = tt_q.all()
            topic_urls = set()
            for row in tt_rows:
                res = _safe_parse_result(row.result_json)
                if not res:
                    continue
                for it in res.get("items") or []:
                    tag = (it.get("consolidated_tag") if use_consolidated else None) or it.get("tag", "")
                    if tag == req.topic:
                        topic_urls.add(row.source_url)
                for fc in res.get("flagged_comments") or []:
                    topics = (fc.get("consolidated_topics") if use_consolidated else None) or fc.get("topics", [])
                    if req.topic in topics:
                        topic_urls.add(row.source_url)
        else:
            is_phrase = req.x_mode == "phrases"
            all_urls = set(url_scores.keys())
            topic_urls = set()
            if all_urls:
                rp_rows = session.query(RawPost.id, RawPost.source_url).filter(
                    RawPost.source_url.in_(list(all_urls))
                ).all()
                pid_to_url = {pid: surl for pid, surl in rp_rows}
                all_pids = set(pid_to_url.keys())
                if all_pids:
                    if is_phrase:
                        kw_rows = session.query(Keyword.raw_post_id, Keyword.phrase).filter(
                            Keyword.is_phrase == True, Keyword.phrase == req.topic,
                            Keyword.raw_post_id.in_(list(all_pids)),
                        ).all()
                    else:
                        kw_rows = session.query(Keyword.raw_post_id, Keyword.word).filter(
                            Keyword.is_phrase == False, Keyword.word == req.topic,
                            Keyword.raw_post_id.in_(list(all_pids)),
                        ).all()
                    for pid, _ in kw_rows:
                        surl = pid_to_url.get(pid)
                        if surl:
                            topic_urls.add(surl)

        # Intersect
        matching_urls = set(url_scores.keys()) & topic_urls
        if not matching_urls:
            return {"question": req.question, "entity": req.entity, "topic": req.topic,
                    "excerpt_count": 0, "answer": "No matching posts found for this entity × topic combination."}

        # Build thread cache for full text
        def _norm_url(url):
            if not url:
                return ""
            return _re.sub(r'^https?://(old|www|new)\.reddit\.com', '', url).rstrip('/').lower()

        thread_cache = None
        try:
            thread_cache = _build_thread_index(req.project_id, session)
        except Exception:
            pass

        # Gather evidence excerpts
        evidence = []
        url_id_to_url = {}
        for url in matching_urls:
            url_id = url.rstrip("/").split("/")[-1]
            url_id_to_url[url_id] = url
            for item in url_scores[url]:
                evidence.append({
                    "score": item["score"],
                    "evidence": item["evidence"],
                    "url_id": url_id,
                    "source_url": url,
                })
        evidence.sort(key=lambda x: abs(x["score"]), reverse=True)
        excerpt_texts = [f"[{e['score']:+.1f}] [post:{e['url_id']}] {e['evidence']}" for e in evidence[:1000]]

        # Build thread-grouped blocks with full text
        thread_blocks = []
        seen_urls = set()
        for exc in evidence:
            url = exc["source_url"]
            if url in seen_urls:
                continue
            seen_urls.add(url)
            url_id = exc["url_id"]
            block_lines = [f"--- Thread [post:{url_id}] ---"]
            block_lines.append(f"  Score: {exc['score']:+.1f} — {exc['evidence'][:200]}")
            thread_data = _get_thread_data(url, thread_cache, _norm_url)
            if thread_data:
                parts = []
                title = thread_data.get("title", "")
                body = thread_data.get("body") or thread_data.get("selftext", "")
                if title:
                    parts.append(f"Title: {title}")
                if body:
                    parts.append(f"Post: {body[:1000]}")
                for c in (thread_data.get("comments") or [])[:10]:
                    c_body = c.get("body", "")
                    if c_body:
                        parts.append(f"Comment: {c_body[:500]}")
                if parts:
                    block_lines.append("  Full text:\n" + "\n".join(parts))
            thread_blocks.append("\n".join(block_lines))
            if len(thread_blocks) >= 80:
                break

        # Generate answer
        tag_notice = f"NOTE: Data is pre-filtered to threads matching tag(s): {', '.join(tag_names)}.\n\n" if tag_names else ""
        quote_instructions = QUOTE_INSTRUCTION_BLOCK if req.request_quotes else ""
        thread_data_str = "\n\n".join(thread_blocks[:60])
        answer_prompt = (
            f"You are a senior analyst examining social media discussions about "
            f"'{req.entity}' specifically in the context of the topic '{req.topic}'.\n"
            f"Total excerpts: {len(excerpt_texts)}, from {len(matching_urls)} threads.\n"
            f"{tag_notice}"
            f"\nUser question: {req.question}\n\n"
            f"EVIDENCE SUMMARIES (sorted by relevance):\n" + "\n".join(excerpt_texts[:500]) + "\n\n"
            f"FULL THREAD TEXT (use these for verbatim quotes):\n{thread_data_str}\n\n"
            "Provide a clear, structured answer with key findings.\n"
            "IMPORTANT: Reference specific post IDs using [post:ID] format.\n"
            "Use bullet points for clarity. Be evidence-based."
            f"{quote_instructions}"
        )

        answer = run_gpt(client, model_name, [
            {"role": "system", "content": (
                f"You are an expert analyst examining social media discussions about "
                f"'{req.entity}' in the context of '{req.topic}'. "
                "Be direct, evidence-based, and always cite post IDs."
            )},
            {"role": "user", "content": answer_prompt},
        ], response_type="text", max_tokens=8000)

        if isinstance(answer, dict) and "error" in answer:
            answer = f"Error: {answer.get('error', 'unknown')}"

        # Verify quotes if requested
        if req.request_quotes and answer and not answer.startswith("Error"):
            answer = _verify_quotes_in_answer(answer, thread_cache, url_id_to_url, _norm_url)

        # Store in history (reuse DimensionCellChat table — dimension=topic for heatmap)
        chat = DimensionCellChat(
            project_id=req.project_id,
            analysis_run_id=req.run_id,
            dimension=f"hm:{req.topic}",
            entity=req.entity,
            question=req.question,
            filters_json=json_module.dumps({
                "excerpt_count": len(excerpt_texts),
                "x_mode": req.x_mode,
                "source": "heatmap",
            }, ensure_ascii=False),
            answer=answer or "",
        )
        session.add(chat)
        session.commit()

        return {
            "id": chat.id,
            "question": req.question,
            "entity": req.entity,
            "topic": req.topic,
            "excerpt_count": len(excerpt_texts),
            "answer": answer,
        }
    except Exception as e:
        session.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        session.close()


@router.get("/heatmap-cell-chat-history")
def get_heatmap_cell_chat_history(
    project_id: int = Query(...),
    run_id: int = Query(...),
    entity: str = Query(""),
    topic: str = Query(""),
):
    """Get chat history for a heatmap cell."""
    from ...db.models import DimensionCellChat
    session = get_session()
    try:
        q = session.query(DimensionCellChat).filter_by(
            project_id=project_id, analysis_run_id=run_id,
        )
        if entity and topic:
            q = q.filter_by(dimension=f"hm:{topic}", entity=entity)
        else:
            q = q.filter(DimensionCellChat.dimension.like("hm:%"))
        rows = q.order_by(DimensionCellChat.created_at.desc()).limit(50).all()
        return [
            {
                "id": r.id,
                "entity": r.entity,
                "topic": r.dimension.removeprefix("hm:") if r.dimension.startswith("hm:") else r.dimension,
                "question": r.question,
                "answer": r.answer,
                "excerpt_count": json_module.loads(r.filters_json or "{}").get("excerpt_count"),
                "created_at": r.created_at.isoformat() if r.created_at else None,
            }
            for r in rows
        ]
    finally:
        session.close()


@router.get("/heatmap-cell-posts")
def heatmap_cell_posts(
    run_id: int = Query(...),
    project_id: int = Query(...),
    entity: str = Query(...),
    topic: str = Query(...),
    x_mode: str = Query("consolidated_tags"),
    source_level: str = Query("all"),
    sentiment: Optional[str] = Query(None),
    keyword: Optional[str] = Query(None),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
    sort_by: Optional[str] = Query("date"),
    sort_dir: Optional[str] = Query("desc"),
    page: int = Query(1, ge=1),
    page_size: int = Query(15, ge=1, le=100),
):
    """Return paginated posts for a specific heatmap cell (entity × topic).

    Resolves matching source_urls by intersecting entity_sentiment and
    topic_tagging ThreadAnalysisResult rows — the same logic used by the
    heatmap itself — then joins back to RawPost + PostAnalysis.
    """
    session = get_session()
    try:
        # 1. entity_sentiment → urls with this entity
        es_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="entity_sentiment"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()

        level_filter = "thread" if source_level == "post" else source_level
        entity_urls: set[str] = set()
        for row in es_rows:
            result = _safe_parse_result(row.result_json)
            if not result:
                continue
            for it in result.get("items") or []:
                st = it.get("source_type", "")
                if source_level != "all" and st != level_filter:
                    continue
                if it.get("entity", "") == entity:
                    entity_urls.add(row.source_url)

        # 2. topic/keyword → urls with this topic
        use_consolidated = x_mode == "consolidated_tags"
        if x_mode in ("consolidated_tags", "topics"):
            tt_rows = session.query(ThreadAnalysisResult).filter_by(
                analysis_run_id=run_id, analysis_type="topic_tagging"
            ).filter(
                (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
            ).all()
            topic_urls: set[str] = set()
            for row in tt_rows:
                res = _safe_parse_result(row.result_json)
                if not res:
                    continue
                for it in res.get("items") or []:
                    tag = (it.get("consolidated_tag") if use_consolidated else None) or it.get("tag", "")
                    if tag == topic:
                        topic_urls.add(row.source_url)
                for fc in res.get("flagged_comments") or []:
                    topics_list = (fc.get("consolidated_topics") if use_consolidated else None) or fc.get("topics", [])
                    if topic in topics_list:
                        topic_urls.add(row.source_url)
        else:
            is_phrase = x_mode == "phrases"
            topic_urls = set()
            if entity_urls:
                rp_rows = session.query(RawPost.id, RawPost.source_url).filter(
                    RawPost.source_url.in_(list(entity_urls))
                ).all()
                pid_to_url = {pid: surl for pid, surl in rp_rows}
                all_pids = set(pid_to_url.keys())
                if all_pids:
                    if is_phrase:
                        kw_rows = session.query(Keyword.raw_post_id, Keyword.phrase).filter(
                            Keyword.is_phrase == True, Keyword.phrase == topic,
                            Keyword.raw_post_id.in_(list(all_pids)),
                        ).all()
                    else:
                        kw_rows = session.query(Keyword.raw_post_id, Keyword.word).filter(
                            Keyword.is_phrase == False, Keyword.word == topic,
                            Keyword.raw_post_id.in_(list(all_pids)),
                        ).all()
                    for pid, _ in kw_rows:
                        surl = pid_to_url.get(pid)
                        if surl:
                            topic_urls.add(surl)

        # 3. Intersect
        matching_urls = entity_urls & topic_urls
        if not matching_urls:
            return {"total": 0, "page": page, "page_size": page_size, "posts": []}

        # 4. Query RawPost + PostAnalysis for those URLs
        q = (
            session.query(RawPost, PostAnalysis)
            .outerjoin(PostAnalysis, (PostAnalysis.raw_post_id == RawPost.id) & (PostAnalysis.project_id == project_id))
            .filter(RawPost.source_url.in_(list(matching_urls)))
        )
        if run_id:
            q = q.filter((PostAnalysis.analysis_run_id == run_id) | (PostAnalysis.id.is_(None)))
        if sentiment:
            q = q.filter(PostAnalysis.sentiment_label == sentiment)
        if keyword:
            q = q.filter(
                (RawPost.title.ilike(f"%{keyword}%")) | (RawPost.snippet.ilike(f"%{keyword}%"))
            )
        if date_from:
            q = q.filter(RawPost.source_created_date >= date_from)
        if date_to:
            q = q.filter(RawPost.source_created_date <= date_to)

        total = q.count()
        sort_map = {
            "date": RawPost.source_created_date,
            "score": RawPost.score,
            "sentiment": PostAnalysis.sentiment_score,
            "-sentiment": PostAnalysis.sentiment_score,
        }
        sort_col = sort_map.get(sort_by, RawPost.source_created_date)
        order = sort_col.asc() if sort_by == "-sentiment" or sort_dir == "asc" else sort_col.desc()
        results = q.order_by(order).offset((page - 1) * page_size).limit(page_size).all()

        posts = []
        for rp, pa in results:
            post_data = {
                "id": rp.id,
                "title": rp.title,
                "snippet": rp.snippet,
                "author": rp.author,
                "subreddit": rp.subreddit,
                "source_url": rp.source_url,
                "score": rp.score,
                "num_comments": rp.num_comments,
                "date": str(rp.source_created_date) if rp.source_created_date else "",
            }
            if pa:
                post_data.update({
                    "sentiment_label": pa.sentiment_label,
                    "sentiment_score": pa.sentiment_score,
                    "summary": pa.summary,
                })
            posts.append(post_data)

        return {"total": total, "page": page, "page_size": page_size, "posts": posts}
    finally:
        session.close()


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


# ------------------------------------------------------------------
#  Entity Explorer — pipeline-based entity tallies with slice filters
# ------------------------------------------------------------------

@router.get("/pipeline-entity-explorer")
def pipeline_entity_explorer(
    run_id: int = Query(...),
    source_level: str = Query("all", description="thread|post|comment|all"),
    subreddits: str = Query("", description="Comma-separated subreddit filter"),
    topics: str = Query("", description="Comma-separated topic tag filter"),
    search_term: str = Query("", description="Free-text search within evidence contexts"),
    use_consolidated: bool = Query(False),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
):
    """Entity mention tallies from pipeline entity_sentiment, with slice filters.

    Returns per-entity counts + avg score + distribution, and available subreddits/topics for filtering.
    """
    session = get_session()
    try:
        from ...db.models import Project
        run = session.query(AnalysisRun).get(run_id)
        if not run:
            return {"entities": [], "subreddits": [], "topics": []}

        # Load entity_sentiment rows
        es_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="entity_sentiment"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()

        # Apply subreddit filter
        sub_list = [s.strip() for s in subreddits.split(",") if s.strip()] if subreddits else []
        if sub_list:
            sub_set = {s.lower() for s in sub_list}
            es_rows = [r for r in es_rows if _extract_subreddit(r.source_url).lower() in sub_set]

        # Apply topic filter
        topic_list = [t.strip() for t in topics.split(",") if t.strip()] if topics else []
        if topic_list:
            topic_set = {t.lower() for t in topic_list}
            tt_rows = session.query(ThreadAnalysisResult).filter_by(
                analysis_run_id=run_id, analysis_type="topic_tagging"
            ).filter(
                (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
            ).all()
            urls_with_topic = set()
            for tr in tt_rows:
                res = _safe_parse_result(tr.result_json)
                if not res: continue
                for it in res.get("items") or []:
                    tag = (it.get("consolidated_tag") if use_consolidated else None) or it.get("tag", "")
                    if tag.lower() in topic_set:
                        urls_with_topic.add(tr.source_url)
                        break
            es_rows = [r for r in es_rows if r.source_url in urls_with_topic]

        # Apply date filter via RawPost
        if date_from or date_to:
            url_set = {r.source_url for r in es_rows}
            if url_set:
                dq = session.query(RawPost.source_url).filter(RawPost.source_url.in_(list(url_set)))
                if date_from:
                    dq = dq.filter(RawPost.source_created_date >= date_from)
                if date_to:
                    dq = dq.filter(RawPost.source_created_date <= date_to)
                allowed_urls = {r[0] for r in dq.all()}
                es_rows = [r for r in es_rows if r.source_url in allowed_urls]

        # Parse items and aggregate per entity
        level_filter = "thread" if source_level == "post" else source_level
        search_lower = search_term.strip().lower() if search_term else ""

        entity_data = {}  # entity → {scores, labels, contexts, urls}
        for row in es_rows:
            result = _safe_parse_result(row.result_json)
            if not result: continue
            for it in result.get("items") or []:
                ent = it.get("entity", "")
                if not ent:
                    continue
                st = it.get("source_type", "")
                if source_level != "all" and st != level_filter:
                    continue
                ctx = it.get("context", "")
                if search_lower and search_lower not in ctx.lower():
                    continue
                score = it.get("score")
                label = it.get("sentiment", "neutral")
                if ent not in entity_data:
                    entity_data[ent] = {"scores": [], "labels": defaultdict(int), "urls": set()}
                if score is not None:
                    entity_data[ent]["scores"].append(score)
                entity_data[ent]["labels"][label] += 1
                entity_data[ent]["urls"].add(row.source_url)

        # Build output
        out = []
        for ent, ed in entity_data.items():
            total = sum(ed["labels"].values())
            avg = round(sum(ed["scores"]) / len(ed["scores"]), 3) if ed["scores"] else 0
            pos = ed["labels"].get("positive", 0)
            neg = ed["labels"].get("negative", 0)
            out.append({
                "entity": ent,
                "count": total,
                "avg_score": avg,
                "positive": pos,
                "negative": neg,
                "neutral": ed["labels"].get("neutral", 0),
                "mixed": ed["labels"].get("mixed", 0),
                "net_sentiment": round((pos - neg) / total, 3) if total else 0,
                "thread_count": len(ed["urls"]),
            })
        out.sort(key=lambda x: -x["count"])

        # Also return available subreddits and topics for the sidebar
        all_es_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="entity_sentiment"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()
        subs = {}
        for r in all_es_rows:
            s = _extract_subreddit(r.source_url)
            if s:
                subs[s] = subs.get(s, 0) + 1
        sub_opts = sorted([{"name": s, "count": c} for s, c in subs.items()], key=lambda x: -x["count"])

        # Load topics
        tt_rows2 = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="topic_tagging"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()
        topic_counts = defaultdict(int)
        for tr in tt_rows2:
            res = _safe_parse_result(tr.result_json)
            if not res: continue
            for it in res.get("items") or []:
                tag = (it.get("consolidated_tag") if use_consolidated else None) or it.get("tag", "")
                if tag:
                    topic_counts[tag] += 1
        topic_opts = sorted([{"name": t, "count": c} for t, c in topic_counts.items()], key=lambda x: -x["count"])

        return {
            "entities": out,
            "subreddits": sub_opts,
            "topics": topic_opts[:50],
        }
    finally:
        session.close()


@router.post("/pipeline-entity-summary")
def pipeline_entity_summary(body: dict):
    """Generate an LLM summary for entities under the current filter slice.

    Body: { run_id, entities (list), source_level, subreddits, topics, search_term,
            use_consolidated, model (optional) }
    """
    from ...llm.gpt_tools import get_client, run_gpt, parse_json_string

    run_id = body.get("run_id")
    entity_list = body.get("entities", [])
    source_level = body.get("source_level", "all")
    sub_list = body.get("subreddits", [])
    topic_list = body.get("topics", [])
    search_term = (body.get("search_term") or "").strip().lower()
    use_consolidated = body.get("use_consolidated", False)
    model_name = body.get("model", "gpt-5.4-mini")

    if not run_id or not entity_list:
        return {"summaries": {}}

    session = get_session()
    try:
        # Load entity_sentiment rows with same filtering as explorer
        es_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="entity_sentiment"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()

        if sub_list:
            sub_set = {s.lower() for s in sub_list}
            es_rows = [r for r in es_rows if _extract_subreddit(r.source_url).lower() in sub_set]

        if topic_list:
            topic_set = {t.lower() for t in topic_list}
            tt_rows = session.query(ThreadAnalysisResult).filter_by(
                analysis_run_id=run_id, analysis_type="topic_tagging"
            ).filter(
                (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
            ).all()
            urls_with_topic = set()
            for tr in tt_rows:
                res = _safe_parse_result(tr.result_json)
                if not res: continue
                for it in res.get("items") or []:
                    tag = (it.get("consolidated_tag") if use_consolidated else None) or it.get("tag", "")
                    if tag.lower() in topic_set:
                        urls_with_topic.add(tr.source_url)
                        break
            es_rows = [r for r in es_rows if r.source_url in urls_with_topic]

        # Collect evidence per entity
        level_filter = "thread" if source_level == "post" else source_level
        entity_evidence = defaultdict(list)
        for row in es_rows:
            result = _safe_parse_result(row.result_json)
            if not result: continue
            for it in result.get("items") or []:
                ent = it.get("entity", "")
                if ent not in entity_list:
                    continue
                st = it.get("source_type", "")
                if source_level != "all" and st != level_filter:
                    continue
                ctx = it.get("context", "")
                if search_term and search_term not in ctx.lower():
                    continue
                score = it.get("score")
                if ctx and score is not None:
                    entity_evidence[ent].append(f"[{score:+.2f}] {ctx[:200]}")

        if not entity_evidence:
            return {"summaries": {}}

        # Resolve model
        from ...api.routes.jobs import _get_model_map
        model_map = _get_model_map()
        api_cfg = model_map.get(model_name, model_map.get("gpt-5.4-mini"))
        client = get_client(api_cfg)
        deployment = api_cfg["deployment"]

        # Build slice description for context
        slice_desc = []
        if sub_list:
            slice_desc.append(f"subreddits: {', '.join(sub_list)}")
        if topic_list:
            slice_desc.append(f"topics: {', '.join(topic_list)}")
        if search_term:
            slice_desc.append(f"search: '{search_term}'")
        slice_ctx = f" (filtered to {'; '.join(slice_desc)})" if slice_desc else ""

        summaries = {}
        for ent in entity_list:
            ev = entity_evidence.get(ent, [])
            if not ev:
                summaries[ent] = "No relevant data for this entity under current filters."
                continue
            sample = ev[:80]
            evidence_block = "\n".join(sample)
            raw = run_gpt(client, deployment, [
                {"role": "system", "content": (
                    "You are an expert analyst. Summarize sentiment towards an entity concisely. "
                    "Highlight key drivers of positive and negative sentiment. Be direct."
                )},
                {"role": "user", "content": (
                    f"Entity: {ent}{slice_ctx}\n"
                    f"Source level: {source_level}\n"
                    f"{len(ev)} mentions total, showing {len(sample)}:\n\n"
                    f"{evidence_block}\n\n"
                    "Provide a 3-5 sentence summary of sentiment towards this entity. "
                    "Call out the main positive and negative themes."
                )},
            ], max_tokens=512)
            summaries[ent] = raw.strip() if raw else "Summary generation failed."

        return {"summaries": summaries}
    finally:
        session.close()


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


# Stop words for phrase co-mention — common low-signal words in social media
_DRILLDOWN_STOP_WORDS = {
    # Pronouns / determiners / auxiliaries
    "i", "me", "my", "we", "us", "our", "you", "your", "he", "she", "it", "they", "them",
    "this", "that", "these", "those", "the", "a", "an", "is", "are", "was", "were", "be",
    "been", "being", "have", "has", "had", "do", "does", "did", "will", "would", "shall",
    "should", "may", "might", "can", "could", "must",
    # Common social-media filler
    "just", "like", "really", "very", "much", "also", "even", "still", "well", "actually",
    "literally", "probably", "maybe", "basically", "definitely", "apparently", "honestly",
    "pretty", "quite", "rather", "simply", "totally", "completely", "absolutely",
    # Reddit / web artifacts
    "http", "https", "www", "com", "org", "reddit", "post", "comment", "thread", "edit",
    "deleted", "removed", "bot", "amp", "nbsp", "gt", "lt", "re",
    # Generic verbs / prepositions
    "get", "got", "getting", "go", "going", "went", "gone", "make", "made", "making",
    "take", "took", "think", "know", "see", "want", "need", "say", "said", "tell",
    "come", "came", "give", "gave", "use", "used", "using", "try", "tried",
    "look", "find", "keep", "let", "put", "set", "seem", "help", "show",
    "call", "called", "ask", "work", "feel", "new", "good", "great", "bad",
    "one", "two", "first", "last", "time", "year", "day", "way", "thing", "things",
    "people", "person", "lot", "lot", "many", "some", "any", "all", "no", "not",
    "don", "doesn", "didn", "won", "wouldn", "couldn", "shouldn", "isn", "aren",
    "wasn", "weren", "hasn", "haven", "hadn", "isn",
    # Numerics and single chars
    "000", "10", "100", "00",
}

# Additional stop phrases for 2-3 gram filtering
_DRILLDOWN_STOP_PHRASES = {
    "don know", "don think", "pretty sure", "make sure", "looks like", "feel like",
    "lot people", "long time", "let know", "going get", "want know",
}


def _is_useless_word(word: str) -> bool:
    """Check if a single word should be filtered from drill-down results."""
    w = word.lower().strip()
    if len(w) <= 2:
        return True
    if w.isdigit():
        return True
    if w in _DRILLDOWN_STOP_WORDS:
        return True
    return False


def _is_useless_phrase(phrase: str) -> bool:
    """Check if a phrase should be filtered from drill-down results."""
    p = phrase.lower().strip()
    if p in _DRILLDOWN_STOP_PHRASES:
        return True
    parts = p.split()
    # If every word in the phrase is a stop word, skip it
    if all(w in _DRILLDOWN_STOP_WORDS or len(w) <= 2 for w in parts):
        return True
    return False


@router.get("/comention-drilldown")
def comention_drilldown(
    project_id: int = Query(...),
    run_id: Optional[int] = Query(None),
    layer_type: str = Query("words", description="words, phrases, or topics"),
    parent_filters: Optional[str] = Query(None, description="JSON array of {type, value} filters from parent layers"),
    limit: int = Query(50),
    min_count: int = Query(5),
    entity_name: Optional[str] = Query(None, description="Filter to posts mentioning this entity (from pipeline)"),
    subreddits: Optional[str] = Query(None, description="Comma-separated subreddit filter"),
    topics: Optional[str] = Query(None, description="Comma-separated topic filter"),
):
    """
    Hierarchical phrase co-mention drill-down. Each call returns child items that co-occur
    with all parent filters applied. Filters out common stop words and useless phrases.
    Supports additional entity/subreddit/topic filtering via pipeline TAR data.
    """
    session = get_session()
    try:
        resolved_run_id = _resolve_run_id(session, project_id, run_id)

        # --- Helper: build topic→raw_post_ids map from pipeline topic_tagging ---
        # Shared by both parent filter resolution and current-layer fetch for "topics".
        _pipeline_topic_map = None  # lazy-loaded

        def _get_pipeline_topic_map():
            nonlocal _pipeline_topic_map
            if _pipeline_topic_map is not None:
                return _pipeline_topic_map
            _pipeline_topic_map = defaultdict(set)
            if not resolved_run_id:
                return _pipeline_topic_map
            # Check if run has consolidated tags
            ar = session.query(AnalysisRun).get(resolved_run_id)
            use_cons = bool(ar and getattr(ar, "has_consolidated_tags", 0))
            tt_rows = session.query(ThreadAnalysisResult).filter_by(
                analysis_run_id=resolved_run_id, analysis_type="topic_tagging"
            ).filter(
                (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
            ).all()
            # Map source_url → raw_post_id
            url_to_rpid = {}
            if tt_rows:
                urls = list({r.source_url for r in tt_rows if r.source_url})
                if urls:
                    rp_rows = session.query(RawPost.id, RawPost.source_url).filter(
                        RawPost.source_url.in_(urls)
                    ).all()
                    url_to_rpid = {u: pid for pid, u in rp_rows}
            for row in tt_rows:
                rpid = row.raw_post_id if row.raw_post_id and row.raw_post_id > 0 else url_to_rpid.get(row.source_url)
                if not rpid:
                    continue
                res = _safe_parse_result(row.result_json)
                if not res:
                    continue
                for it in res.get("items") or []:
                    tag = (it.get("consolidated_tag") if use_cons else None) or it.get("tag", "")
                    if tag:
                        _pipeline_topic_map[tag].add(rpid)
                for fc in res.get("flagged_comments") or []:
                    fc_topics = (fc.get("consolidated_topics") if use_cons else None) or fc.get("topics", [])
                    for t in fc_topics:
                        _pipeline_topic_map[t].add(rpid)
            return _pipeline_topic_map

        # Start with all post IDs, then narrow by parent filters
        base_post_ids = None

        # ── Pipeline-based filters (entity, subreddit, topic) ──
        if resolved_run_id and (entity_name or subreddits or topics):
            # Find qualifying source_urls from pipeline data, then map to RawPost IDs
            from ...db.models import ScrapeJob
            sub_list = [s.strip() for s in subreddits.split(",")] if subreddits else None
            topic_list = [t.strip() for t in topics.split(",")] if topics else None

            # Get entity_sentiment rows (same helper as entity co-mention page)
            tar_rows = _load_comention_rows(session, resolved_run_id, sub_list, topic_list)

            # Further filter by entity_name if provided
            if entity_name:
                ent_lower = entity_name.lower()
                filtered_urls = set()
                for row in tar_rows:
                    res = _safe_parse_result(row.result_json)
                    if not res: continue
                    for it in res.get("items") or []:
                        if it.get("entity", "").lower() == ent_lower:
                            filtered_urls.add(row.source_url)
                            break
                qualifying_urls = filtered_urls
            else:
                qualifying_urls = {r.source_url for r in tar_rows}

            # Map source_urls back to RawPost IDs
            if qualifying_urls:
                from sqlalchemy import or_
                jobs = session.query(ScrapeJob).filter_by(project_id=project_id).all()
                job_ids = [j.id for j in jobs]
                if job_ids:
                    posts = session.query(RawPost.id, RawPost.url).filter(
                        RawPost.scrape_job_id.in_(job_ids)
                    ).all()
                    # Normalize URLs for matching
                    import re as re_module
                    def _norm(u):
                        return re_module.sub(r'^https?://(old|www|new)\.reddit\.com', '', u).rstrip('/').lower()
                    norm_urls = {_norm(u) for u in qualifying_urls}
                    pipeline_post_ids = {p.id for p in posts if _norm(p.url) in norm_urls}
                    base_post_ids = pipeline_post_ids if base_post_ids is None else base_post_ids & pipeline_post_ids
            else:
                base_post_ids = set()  # No matches

        # ── Parent layer filters ──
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
                    # Prefer pipeline topic_tagging data; fall back to PostTopic table
                    topic_map = _get_pipeline_topic_map()
                    if fval in topic_map:
                        ids = topic_map[fval]
                    else:
                        topic = session.query(Topic).filter(Topic.project_id == project_id, Topic.name == fval).first()
                        ids = {r[0] for r in session.query(PostTopic.raw_post_id).filter(PostTopic.topic_id == topic.id).all()} if topic else set()
                else:
                    continue
                base_post_ids = ids if base_post_ids is None else base_post_ids & ids

        # Early exit if filters produced an empty set
        if base_post_ids is not None and len(base_post_ids) == 0:
            return []

        # ── Fetch items with stop-word filtering ──
        # Request more items than limit to account for filtering
        fetch_limit = limit * 3

        if layer_type == "words":
            q = session.query(Keyword.word, func.count(Keyword.id).label("cnt")) \
                .filter(Keyword.is_phrase == False, Keyword.word != "")
            if base_post_ids is not None:
                q = q.filter(Keyword.raw_post_id.in_(base_post_ids))
            q = q.group_by(Keyword.word).having(func.count(Keyword.id) >= min_count) \
                .order_by(func.count(Keyword.id).desc()).limit(fetch_limit)
            items = [{"value": r[0], "count": r[1], "type": "words"}
                     for r in q.all() if not _is_useless_word(r[0])]
            items = items[:limit]
        elif layer_type == "phrases":
            q = session.query(Keyword.phrase, func.count(Keyword.id).label("cnt")) \
                .filter(Keyword.is_phrase == True, Keyword.phrase != "")
            if base_post_ids is not None:
                q = q.filter(Keyword.raw_post_id.in_(base_post_ids))
            q = q.group_by(Keyword.phrase).having(func.count(Keyword.id) >= min_count) \
                .order_by(func.count(Keyword.id).desc()).limit(fetch_limit)
            items = [{"value": r[0], "count": r[1], "type": "phrases"}
                     for r in q.all() if not _is_useless_phrase(r[0])]
            items = items[:limit]
        else:  # topics
            # Prefer pipeline topic_tagging data; fall back to PostTopic table
            topic_map = _get_pipeline_topic_map()
            if topic_map:
                # Count topics intersecting with base_post_ids
                items = []
                for tag, rpids in topic_map.items():
                    if base_post_ids is not None:
                        overlap = rpids & base_post_ids
                    else:
                        overlap = rpids
                    if len(overlap) >= min_count:
                        items.append({"value": tag, "count": len(overlap), "type": "topics"})
                items.sort(key=lambda x: -x["count"])
                items = items[:limit]
            else:
                # Fallback: legacy PostTopic table
                q = session.query(Topic.name, Topic.group_name, func.count(PostTopic.id).label("cnt")) \
                    .join(PostTopic, PostTopic.topic_id == Topic.id) \
                    .filter(Topic.project_id == project_id)
                if base_post_ids is not None:
                    q = q.filter(PostTopic.raw_post_id.in_(base_post_ids))
                q = q.group_by(Topic.name, Topic.group_name).having(func.count(PostTopic.id) >= min_count) \
                    .order_by(func.count(PostTopic.id).desc()).limit(limit)
                items = [{"value": r[0], "group": r[1], "count": r[2], "type": "topics"} for r in q.all()]

        return items
    finally:
        session.close()


@router.get("/drilldown-entities")
def drilldown_entities(
    run_id: int = Query(...),
    use_consolidated: bool = Query(False, description="Return consolidated entity names when available"),
):
    """List entities from the pipeline for use as drill-down filters."""
    session = get_session()
    try:
        has_consolidated = False
        if use_consolidated:
            ar = session.query(AnalysisRun).get(run_id)
            has_consolidated = bool(ar and getattr(ar, "has_consolidated_entities", 0))

        rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="entity_sentiment"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()
        counts = {}
        for row in rows:
            res = _safe_parse_result(row.result_json)
            if not res: continue
            for it in res.get("items") or []:
                if has_consolidated:
                    ent = it.get("consolidated_entity_name") or it.get("entity", "")
                else:
                    ent = it.get("entity", "")
                if ent and ent != "OMIT":
                    counts[ent] = counts.get(ent, 0) + 1
        return sorted([{"name": e, "count": c} for e, c in counts.items()], key=lambda x: -x["count"])
    finally:
        session.close()


# ---------------------------------------------------------------------------
# Co-Mention AI Summary (persisted)
# ---------------------------------------------------------------------------

def _comention_filters_key(filters: list[dict], entity: str | None) -> str:
    """Build a deterministic key from the selected co-mention combination."""
    import hashlib
    canonical = json_module.dumps(
        {"filters": sorted(filters, key=lambda f: (f.get("type", ""), f.get("value", ""))),
         "entity": entity or ""},
        sort_keys=True,
    )
    return hashlib.sha256(canonical.encode()).hexdigest()[:40]


def _resolve_comention_post_ids(session, project_id, run_id, filters, entity_name, subreddits=None, topics=None):
    """Resolve post IDs matching the co-mention filter combination (same logic as comention-drilldown)."""
    from ...db.models import ScrapeJob

    base_post_ids = None

    # Pipeline-based entity/subreddit/topic filter
    if run_id and (entity_name or subreddits or topics):
        sub_list = [s.strip() for s in subreddits.split(",")] if subreddits else None
        topic_list = [t.strip() for t in topics.split(",")] if topics else None
        tar_rows = _load_comention_rows(session, run_id, sub_list, topic_list)

        if entity_name:
            ent_lower = entity_name.lower()
            qualifying_urls = set()
            for row in tar_rows:
                res = _safe_parse_result(row.result_json)
                if not res: continue
                for it in res.get("items") or []:
                    if it.get("entity", "").lower() == ent_lower:
                        qualifying_urls.add(row.source_url)
                        break
        else:
            qualifying_urls = {r.source_url for r in tar_rows}

        if qualifying_urls:
            import re as re_module
            jobs = session.query(ScrapeJob).filter_by(project_id=project_id).all()
            job_ids = [j.id for j in jobs]
            if job_ids:
                posts = session.query(RawPost.id, RawPost.url).filter(
                    RawPost.scrape_job_id.in_(job_ids)
                ).all()
                def _norm(u):
                    return re_module.sub(r'^https?://(old|www|new)\.reddit\.com', '', u).rstrip('/').lower()
                norm_urls = {_norm(u) for u in qualifying_urls}
                pipeline_ids = {p.id for p in posts if _norm(p.url) in norm_urls}
                base_post_ids = pipeline_ids if base_post_ids is None else base_post_ids & pipeline_ids
        else:
            base_post_ids = set()

    # Layer filters (words, phrases, topics)
    # Build pipeline topic map lazily for "topics" filter resolution
    _pipeline_topic_map = None
    def _get_topic_map():
        nonlocal _pipeline_topic_map
        if _pipeline_topic_map is not None:
            return _pipeline_topic_map
        _pipeline_topic_map = defaultdict(set)
        if not run_id:
            return _pipeline_topic_map
        ar = session.query(AnalysisRun).get(run_id)
        use_cons = bool(ar and getattr(ar, "has_consolidated_tags", 0))
        tt_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="topic_tagging"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()
        url_to_rpid = {}
        if tt_rows:
            urls = list({r.source_url for r in tt_rows if r.source_url})
            if urls:
                rp_rows = session.query(RawPost.id, RawPost.source_url).filter(
                    RawPost.source_url.in_(urls)
                ).all()
                url_to_rpid = {u: pid for pid, u in rp_rows}
        for row in tt_rows:
            rpid = row.raw_post_id if row.raw_post_id and row.raw_post_id > 0 else url_to_rpid.get(row.source_url)
            if not rpid:
                continue
            res = _safe_parse_result(row.result_json)
            if not res:
                continue
            for it in res.get("items") or []:
                tag = (it.get("consolidated_tag") if use_cons else None) or it.get("tag", "")
                if tag:
                    _pipeline_topic_map[tag].add(rpid)
            for fc in res.get("flagged_comments") or []:
                fc_topics = (fc.get("consolidated_topics") if use_cons else None) or fc.get("topics", [])
                for t in fc_topics:
                    _pipeline_topic_map[t].add(rpid)
        return _pipeline_topic_map

    for f in (filters or []):
        ftype = f.get("type", "")
        fval = f.get("value", "")
        if ftype == "words":
            ids = {r[0] for r in session.query(Keyword.raw_post_id).filter(Keyword.word == fval).all()}
        elif ftype == "phrases":
            ids = {r[0] for r in session.query(Keyword.raw_post_id).filter(Keyword.phrase == fval).all()}
        elif ftype == "topics":
            # Prefer pipeline topic_tagging data; fall back to PostTopic table
            topic_map = _get_topic_map()
            if fval in topic_map:
                ids = topic_map[fval]
            else:
                topic = session.query(Topic).filter(Topic.project_id == project_id, Topic.name == fval).first()
                ids = {r[0] for r in session.query(PostTopic.raw_post_id).filter(PostTopic.topic_id == topic.id).all()} if topic else set()
        else:
            continue
        base_post_ids = ids if base_post_ids is None else base_post_ids & ids

    return base_post_ids or set()


@router.get("/comention-summary")
def get_comention_summary(
    run_id: int = Query(...),
    filters_key: str = Query(...),
):
    """Check if a persisted summary exists for this co-mention combination."""
    from ...db.models import CoMentionSummary

    session = get_session()
    try:
        row = session.query(CoMentionSummary).filter_by(
            analysis_run_id=run_id, filters_key=filters_key,
        ).first()
        if not row:
            return None
        return {
            "id": row.id,
            "summary": row.summary,
            "post_count": row.post_count,
            "model_used": row.model_used,
            "filters_json": json_module.loads(row.filters_json) if row.filters_json else {},
            "created_at": str(row.created_at) if row.created_at else None,
        }
    finally:
        session.close()


from pydantic import BaseModel as _BaseModelCM


class CoMentionSummaryRequest(_BaseModelCM):
    project_id: int
    run_id: int
    filters: list[dict]      # [{type, value}, ...]
    entity: str | None = None
    subreddits: str | None = None
    topics: str | None = None
    model: str = "gpt-5.4-mini"
    force: bool = False
    request_quotes: bool = False
    question: str | None = None


@router.post("/comention-summary")
def create_comention_summary(req: CoMentionSummaryRequest):
    """Generate and persist an AI summary for a co-mention filter combination."""
    from ...llm.gpt_tools import get_client, run_gpt
    from ..routes.jobs import _get_model_map
    from ...db.models import CoMentionSummary
    import re as _re

    model_map = _get_model_map()
    api_cfg = model_map.get(req.model, list(model_map.values())[0] if model_map else {})
    client = get_client(api_cfg)
    model_name = api_cfg["deployment"]

    # When a custom question is provided or quotes are requested,
    # always force-generate (don't serve cached generic summary).
    has_custom = bool(req.question and req.question.strip()) or req.request_quotes
    filters_key = _comention_filters_key(req.filters, req.entity)

    session = get_session()
    try:
        # Check if already exists (skip cache when custom question/quotes)
        if not has_custom:
            existing = session.query(CoMentionSummary).filter_by(
                analysis_run_id=req.run_id, filters_key=filters_key,
            ).first()
            if existing and not req.force:
                return {
                    "id": existing.id,
                    "summary": existing.summary,
                    "post_count": existing.post_count,
                    "model_used": existing.model_used,
                    "filters_json": json_module.loads(existing.filters_json) if existing.filters_json else {},
                    "created_at": str(existing.created_at) if existing.created_at else None,
                    "cached": True,
                }
            if existing and req.force:
                session.delete(existing)
                session.flush()

        # Resolve matching posts
        post_ids = _resolve_comention_post_ids(
            session, req.project_id, req.run_id,
            req.filters, req.entity, req.subreddits, req.topics,
        )
        if not post_ids:
            raise HTTPException(status_code=400, detail="No posts match this combination")

        # Load post content
        posts = session.query(RawPost).filter(RawPost.id.in_(post_ids)).all()

        # Build thread cache + URL mapping for quote verification
        thread_cache = None
        url_id_to_url = {}
        if req.request_quotes:
            try:
                thread_cache = _build_thread_index(req.project_id, session)
            except Exception:
                pass

        blocks = []
        for p in posts[:200]:
            sub = p.subreddit or ""
            title = (p.title or "")[:120]
            body = (p.snippet or "")[:600]
            url_id = (p.source_url or "").rstrip("/").split("/")[-1] if p.source_url else str(p.id)
            url_id_to_url[url_id] = p.source_url or ""
            blocks.append(f"[post:{url_id}] [r/{sub}] {title}\n{body}")

        # Build the filter description for the prompt
        desc_parts = []
        for f in req.filters:
            desc_parts.append(f"{f['type']}: {f['value']}")
        if req.entity:
            desc_parts.append(f"entity: {req.entity}")
        filter_desc = " + ".join(desc_parts)

        custom_question = (req.question or "").strip()
        question_text = custom_question if custom_question else (
            f"What are the main themes, sentiment patterns, and notable insights?"
        )
        quote_instructions = QUOTE_INSTRUCTION_BLOCK if req.request_quotes else ""

        system = (
            "You are a senior analyst summarizing social media discussions. "
            "Provide a structured, insightful summary of the recurring themes, sentiments, "
            "and key points from these posts. Be specific and cite [post:ID] references."
        )
        user = (
            f"Analyze the following {len(posts)} posts that co-mention: {filter_desc}\n\n"
            f"{question_text}\n\n"
            + "\n---\n".join(blocks[:200])
            + quote_instructions
        )

        answer = run_gpt(client, model_name, [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ], response_type="text", max_tokens=8000)

        if isinstance(answer, dict) and "error" in answer:
            raise HTTPException(status_code=500, detail=answer.get("error", "LLM error"))

        # Verify quotes if requested
        if req.request_quotes and answer and not answer.startswith("Error"):
            def _norm_url(url):
                return _re.sub(r'^https?://(old|www|new)\.reddit\.com', '', url).rstrip('/').lower()
            answer = _verify_quotes_in_answer(answer, thread_cache, url_id_to_url, _norm_url)

        # Persist (only generic summaries, not custom questions)
        if not has_custom:
            row = CoMentionSummary(
                analysis_run_id=req.run_id,
                project_id=req.project_id,
                filters_key=filters_key,
                filters_json=json_module.dumps(
                    {"filters": req.filters, "entity": req.entity}, ensure_ascii=False
                ),
                summary=answer or "",
                post_count=len(posts),
                model_used=req.model,
            )
            session.add(row)
            session.commit()

        return {
            "id": 0,
            "summary": answer or "",
            "post_count": len(posts),
            "model_used": req.model,
            "filters_json": {"filters": req.filters, "entity": req.entity},
            "created_at": None,
            "cached": False,
        }
    except HTTPException:
        raise
    except Exception as e:
        session.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        session.close()


@router.get("/comention-drilldown-posts")
def comention_drilldown_posts(
    project_id: int = Query(...),
    run_id: Optional[int] = Query(None),
    filters: Optional[str] = Query(None, description="JSON array of {type, value} from selected layers"),
    entity_name: Optional[str] = Query(None),
    subreddits: Optional[str] = Query(None),
    topics_filter: Optional[str] = Query(None, alias="topics"),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=100),
    sort_by: str = Query("date"),
):
    """Paginated posts for a co-mention drilldown intersection."""
    session = get_session()
    try:
        parsed_filters = []
        if filters:
            try:
                parsed_filters = json_module.loads(filters)
            except Exception:
                pass

        post_ids = _resolve_comention_post_ids(
            session, project_id, run_id,
            parsed_filters, entity_name, subreddits, topics_filter,
        )
        if not post_ids:
            return {"total": 0, "page": page, "page_size": page_size, "posts": []}

        q = (
            session.query(RawPost, PostAnalysis)
            .outerjoin(PostAnalysis, (PostAnalysis.raw_post_id == RawPost.id) & (PostAnalysis.project_id == project_id))
            .filter(RawPost.id.in_(post_ids))
        )
        if run_id:
            q = q.filter((PostAnalysis.analysis_run_id == run_id) | (PostAnalysis.id.is_(None)))

        total = q.count()
        sort_map = {
            "date": RawPost.source_created_date,
            "score": RawPost.score,
            "sentiment": PostAnalysis.sentiment_score,
        }
        sort_col = sort_map.get(sort_by, RawPost.source_created_date)
        results = q.order_by(sort_col.desc()).offset((page - 1) * page_size).limit(page_size).all()

        posts = []
        for rp, pa in results:
            d = {
                "id": rp.id,
                "title": rp.title,
                "snippet": (rp.snippet or "")[:200],
                "subreddit": rp.subreddit,
                "source_url": rp.source_url,
                "score": rp.score,
                "num_comments": rp.num_comments,
                "date": str(rp.source_created_date) if rp.source_created_date else "",
            }
            if pa:
                d["sentiment_label"] = pa.sentiment_label
                d["sentiment_score"] = pa.sentiment_score
            posts.append(d)

        return {"total": total, "page": page, "page_size": page_size, "posts": posts}
    finally:
        session.close()


@router.get("/posts-filter-options")
def posts_filter_options(
    project_id: int = Query(...),
    run_id: Optional[int] = Query(None),
):
    """Return available filter values for the Posts tab (subreddits, intents, topics, entities)."""
    session = get_session()
    rid = _resolve_run_id(session, project_id, run_id)
    try:
        # Subreddits
        run_post_ids = _post_ids_for_run(session, rid)
        sub_q = (
            session.query(RawPost.subreddit, func.count(RawPost.id))
            .filter(RawPost.subreddit != "", RawPost.subreddit.isnot(None))
        )
        if run_post_ids is not None:
            sub_q = sub_q.filter(RawPost.id.in_(run_post_ids) if run_post_ids else RawPost.id == -1)
        sub_rows = sub_q.group_by(RawPost.subreddit).all()
        subreddits = sorted(
            [{"name": s, "count": c} for s, c in sub_rows if s],
            key=lambda x: -x["count"]
        )

        # Sentiment labels
        sent_q = session.query(
            PostAnalysis.sentiment_label, func.count(PostAnalysis.id)
        ).filter(
            PostAnalysis.project_id == project_id,
            PostAnalysis.sentiment_label != "",
        )
        if rid:
            sent_q = sent_q.filter(PostAnalysis.analysis_run_id == rid)
        sentiments = [{"name": s, "count": c} for s, c in sent_q.group_by(PostAnalysis.sentiment_label).all() if s]

        # Intents
        intent_q = session.query(
            PostAnalysis.intent, func.count(PostAnalysis.id)
        ).filter(
            PostAnalysis.project_id == project_id,
            PostAnalysis.intent != "",
        )
        if rid:
            intent_q = intent_q.filter(PostAnalysis.analysis_run_id == rid)
        intents = [{"name": i, "count": c} for i, c in intent_q.group_by(PostAnalysis.intent).all() if i]

        # Topics
        topic_q = (
            session.query(Topic.name, func.count(PostTopic.id))
            .join(PostTopic, PostTopic.topic_id == Topic.id)
            .filter(Topic.project_id == project_id)
        )
        if rid:
            topic_q = topic_q.filter(PostTopic.analysis_run_id == rid)
        topics = sorted(
            [{"name": t, "count": c} for t, c in topic_q.group_by(Topic.name).all() if t],
            key=lambda x: -x["count"]
        )

        # Entities (from PostEntity)
        ent_q = (
            session.query(PostEntity.entity_name, func.count(PostEntity.id))
            .filter(PostEntity.project_id == project_id)
        )
        if rid:
            ent_q = ent_q.filter(PostEntity.analysis_run_id == rid)
        entities = sorted(
            [{"name": e, "count": c} for e, c in ent_q.group_by(PostEntity.entity_name).all() if e],
            key=lambda x: -x["count"]
        )[:60]

        return {
            "subreddits": subreddits,
            "sentiments": sentiments,
            "intents": intents,
            "topics": topics[:50],
            "entities": entities,
        }
    finally:
        session.close()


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
    source_urls: Optional[str] = Query(None, description="Comma-separated source URLs to filter by"),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
    sort_by: Optional[str] = Query(None, description="date|score|comments|sentiment"),
    sort_dir: Optional[str] = Query("desc", description="asc|desc"),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
):
    """
    Universal filtered post list — powers click-through from any chart element.
    Every filter is optional; combine them to narrow down.
    """
    session = get_session()
    rid = _resolve_run_id(session, project_id, run_id)
    run_post_ids = _post_ids_for_run(session, rid)
    join_condition = (PostAnalysis.raw_post_id == RawPost.id) & (PostAnalysis.project_id == project_id)
    if rid:
        join_condition = join_condition & (PostAnalysis.analysis_run_id == rid)
    q = (
        session.query(RawPost, PostAnalysis)
        .outerjoin(PostAnalysis, join_condition)
    )
    if run_post_ids is not None:
        if run_post_ids:
            q = q.filter(RawPost.id.in_(run_post_ids))
        else:
            q = q.filter(RawPost.id == -1)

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

    # Source URL filter (e.g. from sentiment cluster drill-down)
    if source_urls:
        import re as _re
        url_list = [u.strip() for u in source_urls.split(",") if u.strip()]
        if url_list:
            # Normalize: strip domain variant prefix to get path, then match any variant
            def _url_path(url):
                return _re.sub(r'^https?://(old|www|new)\.reddit\.com', '', url).rstrip('/')
            paths = [_url_path(u) for u in url_list]
            # Build expanded list with common domain variants
            expanded = set(url_list)
            for p in paths:
                for prefix in ['https://www.reddit.com', 'https://old.reddit.com']:
                    expanded.add(prefix + p)
                    expanded.add(prefix + p + '/')
            q = q.filter(RawPost.source_url.in_(list(expanded)))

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
            topic_q = session.query(PostTopic.raw_post_id).filter(PostTopic.topic_id == topic.id)
            if rid:
                topic_q = topic_q.filter(PostTopic.analysis_run_id == rid)
            topic_post_ids = {r[0] for r in topic_q.all()}
            q = q.filter(RawPost.id.in_(topic_post_ids))

    # Entity filter
    if entity_name:
        ent_q = session.query(PostEntity.raw_post_id).filter(
            PostEntity.project_id == project_id,
            PostEntity.entity_name == entity_name,
        )
        if rid:
            ent_q = ent_q.filter(PostEntity.analysis_run_id == rid)
        ent_post_ids = {r[0] for r in ent_q.all()}
        q = q.filter(RawPost.id.in_(ent_post_ids))

    # Word / phrase filter
    if word:
        kw_q = session.query(Keyword.raw_post_id).filter(Keyword.word == word)
        if rid:
            kw_q = kw_q.filter(Keyword.analysis_run_id == rid)
        kw_ids = {r[0] for r in kw_q.all()}
        q = q.filter(RawPost.id.in_(kw_ids))
    if phrase:
        kp_q = session.query(Keyword.raw_post_id).filter(Keyword.phrase == phrase)
        if rid:
            kp_q = kp_q.filter(Keyword.analysis_run_id == rid)
        kp_ids = {r[0] for r in kp_q.all()}
        q = q.filter(RawPost.id.in_(kp_ids))

    total = q.count()
    offset = (page - 1) * page_size

    # Sorting
    sort_map = {
        "date": RawPost.source_created_date,
        "score": RawPost.score,
        "comments": RawPost.num_comments,
        "sentiment": PostAnalysis.sentiment_score,
    }
    sort_col = sort_map.get(sort_by, RawPost.source_created_date)
    order = sort_col.asc() if sort_dir == "asc" else sort_col.desc()
    results = q.order_by(order).offset(offset).limit(page_size).all()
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


# =====================================================
# Pipeline-aware endpoints (ThreadAnalysisResult data)
# =====================================================

import re
from pathlib import Path

DATA_DIR = Path(__file__).resolve().parent.parent.parent.parent / "data"


def _normalize_reddit_url(url: str) -> str:
    """Normalize Reddit URLs for matching: strip scheme differences, old/www/new, trailing slashes."""
    if not url:
        return ""
    url = re.sub(r'^https?://(old|www|new)\.reddit\.com', '', url)
    url = url.rstrip('/')
    return url.lower()


def _date_to_bucket(date_str: str, bucket: str = "daily") -> str:
    """Convert a date string to a time bucket key.
    bucket: 'daily' | 'weekly' | 'monthly'
    """
    if not date_str or date_str == "aggregate":
        return "aggregate"
    day = str(date_str)[:10]  # YYYY-MM-DD
    if bucket == "monthly":
        return day[:7]  # YYYY-MM
    elif bucket == "weekly":
        # ISO week start (Monday)
        from datetime import date as _date_cls
        try:
            parts = day.split("-")
            d = _date_cls(int(parts[0]), int(parts[1]), int(parts[2]))
            monday = d - __import__('datetime').timedelta(days=d.weekday())
            return monday.isoformat()
        except (ValueError, IndexError):
            return day
    return day


def _build_date_index_for_run(session, run_id: int) -> dict:
    """Build a normalized-URL → date mapping for a pipeline run.
    
    Priority order:
    1. ThreadAnalysisResult.source_created_date column (best — always available for new runs)
    2. thread_dates.json persisted during pipeline execution
    3. RawPost.source_created_date (for DB-mode runs with raw_post_id > 0)
    4. Staging discovered.jsonl fallback (legacy preview runs)
    """
    from ...db.models import AnalysisRun, ScrapeJob
    import json as _json

    date_index = {}  # normalized_url -> datetime string

    # --- Source 1: Direct column on ThreadAnalysisResult ---
    rows = (
        session.query(ThreadAnalysisResult.source_url, ThreadAnalysisResult.source_created_date)
        .filter(ThreadAnalysisResult.analysis_run_id == run_id)
        .distinct()
        .all()
    )
    for url, dt_str in rows:
        if url and dt_str:
            date_index[_normalize_reddit_url(url)] = str(dt_str)

    if date_index:
        return date_index

    # --- Source 2: thread_dates.json from pipeline run logs ---
    dates_file = DATA_DIR / "logs" / "pipeline_runs" / str(run_id) / "thread_dates.json"
    if dates_file.exists():
        try:
            raw = _json.loads(dates_file.read_text(encoding="utf-8"))
            for url, dt_str in raw.items():
                if url and dt_str:
                    date_index[_normalize_reddit_url(url)] = str(dt_str)
        except Exception:
            pass
    if date_index:
        return date_index

    # --- Source 3: RawPost join (DB-mode runs) ---
    db_rows = (
        session.query(ThreadAnalysisResult.source_url, RawPost.source_created_date)
        .join(RawPost, ThreadAnalysisResult.raw_post_id == RawPost.id)
        .filter(
            ThreadAnalysisResult.analysis_run_id == run_id,
            ThreadAnalysisResult.raw_post_id > 0,
        )
        .distinct()
        .all()
    )
    for url, dt in db_rows:
        if url and dt:
            date_index[_normalize_reddit_url(url)] = str(dt)
    if date_index:
        return date_index

    # --- Source 4: Staging discovered.jsonl fallback ---
    run = session.query(AnalysisRun).get(run_id)
    if not run:
        return date_index
    jobs = session.query(ScrapeJob).filter_by(project_id=run.project_id).all()

    def _scan_disc(disc_file):
        """Read a discovered.jsonl and add dates to date_index."""
        if not disc_file.exists():
            return
        try:
            with open(disc_file, encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    item = _json.loads(line)
                    url = item.get("url", "")
                    date_str = item.get("source_created_date")
                    if not date_str and item.get("source_created_utc"):
                        try:
                            from datetime import datetime as _dt, timezone as _tz
                            date_str = _dt.fromtimestamp(item["source_created_utc"], tz=_tz.utc).isoformat()
                        except (ValueError, TypeError, OSError):
                            pass
                    if url and date_str:
                        date_index[_normalize_reddit_url(url)] = str(date_str)
        except Exception:
            pass

    # Check project-scoped staging first (data/projects/{pid}/staging/{job_id}/)
    projects_base = DATA_DIR / "projects" / str(run.project_id) / "staging"
    if projects_base.exists():
        for job in jobs:
            _scan_disc(projects_base / str(job.id) / "discovered.jsonl")

    # Also check global staging (data/staging/*/)
    staging_base = DATA_DIR / "staging"
    if staging_base.exists():
        for subdir in staging_base.iterdir():
            if not subdir.is_dir() or subdir.name == "analysis-runs":
                continue
            _scan_disc(subdir / "discovered.jsonl")

    return date_index


def _pipeline_rows_with_dates(session, run_id: int, analysis_type: str):
    """Return list of (ThreadAnalysisResult, date_string) tuples."""
    date_index = _build_date_index_for_run(session, run_id)

    rows = (
        session.query(ThreadAnalysisResult)
        .filter(
            ThreadAnalysisResult.analysis_run_id == run_id,
            ThreadAnalysisResult.analysis_type == analysis_type,
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == ""),
        )
        .all()
    )

    result = []
    for r in rows:
        norm_url = _normalize_reddit_url(r.source_url or "")
        date_str = date_index.get(norm_url)
        result.append((r, date_str))
    return result


# -------------------------------------------------------
#  Entity Co-Mention Heatmap
# -------------------------------------------------------

def _extract_subreddit(url: str) -> str:
    """Extract subreddit name from a Reddit URL."""
    import re
    m = re.search(r'reddit\.com/r/([^/]+)', url or '')
    return m.group(1) if m else ''


def _get_tag_filtered_post_ids(session, project_id, tag_ids):
    """Return set of raw_post_id where ALL specified tags matched (score >= 0.5).
    Returns None if tag_ids is empty/None (meaning no filtering)."""
    if not tag_ids:
        return None
    from ...db.models import TagDefinition, ThreadTag
    # Validate tag_ids belong to the project
    valid_ids = {
        td.id for td in
        session.query(TagDefinition.id).filter(
            TagDefinition.project_id == project_id,
            TagDefinition.id.in_(tag_ids),
        ).all()
    }
    if not valid_ids:
        return set()  # no valid tags → empty set → nothing passes
    # Get post_ids that matched each tag, then intersect
    post_id_sets = []
    for tid in valid_ids:
        ids = {
            tt.raw_post_id for tt in
            session.query(ThreadTag.raw_post_id).filter(
                ThreadTag.tag_definition_id == tid,
                ThreadTag.matched == True,
                ThreadTag.raw_post_id.isnot(None),
            ).all()
        }
        post_id_sets.append(ids)
    return set.intersection(*post_id_sets) if post_id_sets else set()


def _get_tag_names(session, project_id, tag_ids):
    """Return list of tag names for the given IDs."""
    if not tag_ids:
        return []
    from ...db.models import TagDefinition
    rows = session.query(TagDefinition.name).filter(
        TagDefinition.project_id == project_id,
        TagDefinition.id.in_(tag_ids),
    ).all()
    return [r.name for r in rows]


QUOTE_INSTRUCTION_BLOCK = (
    "\n\nQUOTE FORMAT INSTRUCTIONS:\n"
    "The user has requested verbatim quotes. For every claim you make, include at least one "
    "direct quote from the source data using EXACTLY this format (double curly braces):\n"
    '    {{"quote": "exact verbatim text from the post or comment", "source_thread": "POST_ID"}}\n'
    "Rules:\n"
    "- Copy the quote EXACTLY as it appears in the source text — do not paraphrase or edit.\n"
    "- source_thread must be the post ID from the [post:ID] reference.\n"
    "- Place each quote on its own line.\n"
    "- Include multiple quotes when relevant.\n"
    "- Every major point should be backed by at least one quote.\n"
)


def _get_thread_data(source_url, thread_cache=None, _norm_url_fn=None):
    """Return thread dict {title, body, comments, author, ...} from the richest source.

    Priority 1: staging JSONL offset index (built by meta-analysis — the data
    the analysis was built on).
    Priority 2: RawPost + on-disk JSON file (individual scrape output).
    Returns None if not found anywhere.
    """
    if not source_url:
        return None
    import os as _os

    # Priority 1: staging cache (fetched/combined JSONL via offset index)
    if thread_cache:
        import re as _re
        norm_key = _norm_url_fn(source_url) if _norm_url_fn else source_url
        item = thread_cache.get(norm_key)
        if item and (item.get("body") or item.get("comments")):
            return item

    # Priority 2: RawPost on-disk file
    try:
        session = get_session()
        post = session.query(RawPost).filter_by(source_url=source_url).first()
        if post and post.file_path:
            base_dir = _os.path.dirname(_os.path.dirname(_os.path.dirname(_os.path.dirname(__file__))))
            full_path = _os.path.join(base_dir, post.file_path)
            if _os.path.exists(full_path):
                with open(full_path, "r", encoding="utf-8") as f:
                    raw_data = json_module.load(f)
                session.close()
                return raw_data
        session.close()
    except Exception:
        pass

    # Last resort: staging cache even without body (title-only from discovered.jsonl)
    if thread_cache:
        norm_key = _norm_url_fn(source_url) if _norm_url_fn else source_url
        item = thread_cache.get(norm_key)
        if item:
            return item

    return None


def _get_thread_text(thread_cache, source_url, _norm_url_fn):
    """Get the full concatenated text for a thread.

    Tries RawPost + on-disk JSON first (richest data from combine/scrape),
    falls back to staging cache.
    """
    if not source_url:
        return ""
    thread_data = _get_thread_data(source_url, thread_cache, _norm_url_fn)
    if not thread_data:
        return ""
    parts = []
    title = thread_data.get("title", "")
    body = thread_data.get("body") or thread_data.get("selftext", "")
    if title:
        parts.append(title)
    if body:
        parts.append(body)
    for c in (thread_data.get("comments") or []):
        c_body = c.get("body", "")
        if c_body:
            parts.append(c_body)
    return "\n".join(parts)


def _verify_quotes_in_answer(answer: str, thread_cache, url_id_to_url: dict, _norm_url_fn) -> str:
    """Parse {{"quote": "...", "source_thread": "..."}} blocks from the LLM answer,
    verify each against actual thread content, and replace with scored markers.

    Marker format: [[VQ|<score>|<quote_text>|<source_thread>]]
    Score: 0-100 integer representing match quality.
    """
    import re
    from difflib import SequenceMatcher

    pattern = re.compile(
        r'\{\{["\s]*quote["\s]*:\s*"((?:[^"\\]|\\.)*)"\s*,\s*'
        r'["\s]*source_thread["\s]*:\s*"((?:[^"\\]|\\.)*)"\s*\}\}',
        re.DOTALL
    )

    def _best_fuzzy_score(quote_text: str, full_text: str) -> int:
        """Find the best fuzzy match score for quote_text within full_text."""
        if not full_text or not quote_text:
            return 0
        quote_lower = quote_text.lower().strip()
        full_lower = full_text.lower()
        # Exact substring match
        if quote_lower in full_lower:
            return 100
        # Sliding window fuzzy match
        q_len = len(quote_lower)
        if q_len == 0:
            return 0
        best = 0
        # Use SequenceMatcher on overlapping windows
        step = max(1, q_len // 4)
        for i in range(0, max(1, len(full_lower) - q_len + 1), step):
            window = full_lower[i:i + q_len + q_len // 2]
            ratio = SequenceMatcher(None, quote_lower, window).ratio()
            score = int(ratio * 100)
            if score > best:
                best = score
            if best >= 95:
                break
        return best

    def _replace_match(m):
        quote_text = m.group(1).replace('\\"', '"').replace('\\n', '\n')
        source_id = m.group(2).strip()
        # Look up thread content
        source_url = url_id_to_url.get(source_id, "")
        full_text = _get_thread_text(thread_cache, source_url, _norm_url_fn) if source_url else ""
        score = _best_fuzzy_score(quote_text, full_text)
        # Escape pipe characters in quote text for our marker format
        safe_quote = quote_text.replace("|", "¦")
        return f"[[VQ|{score}|{safe_quote}|{source_id}]]"

    return pattern.sub(_replace_match, answer)


def _load_comention_rows(session, run_id, subreddits=None, topics=None):
    """Load entity_sentiment TAR rows, optionally filtered by subreddit and/or topic.
    Returns filtered rows list."""
    rows = session.query(ThreadAnalysisResult).filter_by(
        analysis_run_id=run_id, analysis_type="entity_sentiment"
    ).filter(
        (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
    ).all()

    # Filter by subreddit (from source_url)
    if subreddits:
        sub_set = {s.lower() for s in subreddits}
        rows = [r for r in rows if _extract_subreddit(r.source_url).lower() in sub_set]

    # Filter by topic — keep rows whose source_url has at least one matching topic
    if topics:
        topic_set = {t.lower() for t in topics}
        topic_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="topic_tagging"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()
        urls_with_topic = set()
        for tr in topic_rows:
            res = _safe_parse_result(tr.result_json)
            if not res: continue
            for it in res.get("items") or []:
                tag = (it.get("consolidated_tag") or it.get("tag", "")).lower()
                if tag in topic_set:
                    urls_with_topic.add(tr.source_url)
                    break
        rows = [r for r in rows if r.source_url in urls_with_topic]

    return rows


def _normalize_comention_level(level: str | None) -> str:
    """Normalize URL/query variants for co-mention granularity."""
    value = (level or "post").strip().lower().replace(" ", "+")
    if value in {"all", "thread+post", "post_comment", "post-comment"}:
        return "post+comment"
    if value not in {"thread", "post", "comment", "post+comment"}:
        return "post"
    return value


@router.get("/pipeline-comention-subreddits")
def pipeline_comention_subreddits(run_id: int = Query(...)):
    """List all subreddits that appear in entity_sentiment results for a run."""
    session = get_session()
    try:
        rows = session.query(ThreadAnalysisResult.source_url).filter_by(
            analysis_run_id=run_id, analysis_type="entity_sentiment"
        ).distinct().all()
        subs = {}
        for (url,) in rows:
            s = _extract_subreddit(url)
            if s:
                subs[s] = subs.get(s, 0) + 1
        return sorted([{"name": s, "count": c} for s, c in subs.items()], key=lambda x: -x["count"])
    finally:
        session.close()


@router.get("/pipeline-comention-topics")
def pipeline_comention_topics(run_id: int = Query(...), use_consolidated: bool = Query(False)):
    """List all topics that appear in topic_tagging results for a run."""
    session = get_session()
    try:
        rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="topic_tagging"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()
        counts = {}
        for row in rows:
            res = _safe_parse_result(row.result_json)
            if not res: continue
            for it in res.get("items") or []:
                tag = (it.get("consolidated_tag") if use_consolidated else None) or it.get("tag", "")
                if tag:
                    counts[tag] = counts.get(tag, 0) + 1
        return sorted([{"name": t, "count": c} for t, c in counts.items()], key=lambda x: -x["count"])
    finally:
        session.close()


@router.get("/pipeline-comention-matrix")
def pipeline_comention_matrix(
    run_id: int = Query(...),
    level: str = Query("post", description="thread|post|comment — co-mention granularity"),
    subreddits: str = Query(None, description="Comma-separated subreddit filter"),
    topics: str = Query(None, description="Comma-separated topic filter"),
):
    """Build an entity co-mention frequency matrix from entity_sentiment results.

    'level' controls how co-occurrence is defined:
      - thread: two entities anywhere in the same thread (any source_type)
      - post:   two entities both with source_type='thread' (the main post)
      - comment: two entities sharing the same comment_id
    Returns {entities: [str], matrix: [[int]], total_threads: int}
    """
    session = get_session()
    try:
        level = _normalize_comention_level(level)
        sub_list = [s.strip() for s in subreddits.split(",")] if subreddits else None
        topic_list = [t.strip() for t in topics.split(",")] if topics else None
        rows = _load_comention_rows(session, run_id, sub_list, topic_list)

        from collections import defaultdict
        from itertools import combinations

        pair_counts = defaultdict(int)
        entity_counts = defaultdict(int)
        total_threads = len(rows)

        for row in rows:
            result = _safe_parse_result(row.result_json)
            if not result: continue
            items = result.get("items") or []

            if level == "thread":
                # All entities in the thread co-occur
                entities = list({it.get("entity", "") for it in items if it.get("entity")})
                for e in entities:
                    entity_counts[e] += 1
                for a, b in combinations(sorted(entities), 2):
                    pair_counts[(a, b)] += 1

            elif level == "post":
                # Only items with source_type='thread' (the main post body)
                entities = list({it.get("entity", "") for it in items
                                 if it.get("entity") and it.get("source_type") == "thread"})
                for e in entities:
                    entity_counts[e] += 1
                for a, b in combinations(sorted(entities), 2):
                    pair_counts[(a, b)] += 1

            elif level == "comment":
                # Group by comment_id, co-mention within same comment
                by_comment = defaultdict(set)
                for it in items:
                    cid = it.get("comment_id", "")
                    entity = it.get("entity", "")
                    st = it.get("source_type", "")
                    if entity:
                        key = cid if cid else ("__thread__" if st == "thread" else "__other__")
                        by_comment[key].add(entity)
                for cid, entities in by_comment.items():
                    for e in entities:
                        entity_counts[e] += 1
                    for a, b in combinations(sorted(entities), 2):
                        pair_counts[(a, b)] += 1

            elif level == "post+comment":
                # Group by unit: the post body is one unit, each comment is another
                by_unit = defaultdict(set)
                for it in items:
                    entity = it.get("entity", "")
                    if not entity:
                        continue
                    st = it.get("source_type", "")
                    cid = it.get("comment_id", "")
                    if st == "thread":
                        by_unit["__post__"].add(entity)
                    elif cid:
                        by_unit[cid].add(entity)
                counted_entities = set()
                counted_pairs = set()
                for uid, entities in by_unit.items():
                    for e in entities:
                        if e not in counted_entities:
                            entity_counts[e] += 1
                            counted_entities.add(e)
                    for a, b in combinations(sorted(entities), 2):
                        if (a, b) not in counted_pairs:
                            pair_counts[(a, b)] += 1
                            counted_pairs.add((a, b))

        # Build sorted entity list (by total count desc)
        all_entities = sorted(entity_counts.keys(), key=lambda e: -entity_counts[e])
        n = len(all_entities)
        idx = {e: i for i, e in enumerate(all_entities)}

        # Build symmetric matrix
        matrix = [[0] * n for _ in range(n)]
        for (a, b), cnt in pair_counts.items():
            i, j = idx[a], idx[b]
            matrix[i][j] = cnt
            matrix[j][i] = cnt
        # Diagonal = self-mention count
        for e, cnt in entity_counts.items():
            matrix[idx[e]][idx[e]] = cnt

        return {
            "entities": all_entities,
            "matrix": matrix,
            "entity_counts": {e: c for e, c in entity_counts.items()},
            "total_threads": total_threads,
        }
    finally:
        session.close()


@router.get("/pipeline-comention-detail")
def pipeline_comention_detail(
    run_id: int = Query(...),
    entity_a: str = Query(...),
    entity_b: str = Query(...),
    level: str = Query("post", description="thread|post|comment"),
    subreddits: str = Query(None, description="Comma-separated subreddit filter"),
    topics: str = Query(None, description="Comma-separated topic filter"),
):
    """Return details for a specific entity pair co-mention cell:
    - threads/posts/comments where both entities appear
    - topic distribution across those co-mentions
    - sentiment summary per entity within the co-mentioned items
    """
    session = get_session()
    try:
        level = _normalize_comention_level(level)
        sub_list = [s.strip() for s in subreddits.split(",")] if subreddits else None
        topic_list = [t.strip() for t in topics.split(",")] if topics else None
        rows = _load_comention_rows(session, run_id, sub_list, topic_list)

        co_threads = []  # [{source_url, title, entities: {a: {sentiment, score}, b: ...}, items: [...]}]
        entity_a_sent = []
        entity_b_sent = []

        for row in rows:
            result = _safe_parse_result(row.result_json)
            if not result: continue
            items = result.get("items") or []

            if level == "thread":
                entities_in = {it.get("entity", "") for it in items if it.get("entity")}
                if entity_a in entities_in and entity_b in entities_in:
                    a_items = [it for it in items if it.get("entity") == entity_a]
                    b_items = [it for it in items if it.get("entity") == entity_b]
                    co_threads.append({
                        "source_url": row.source_url,
                        "a_items": a_items, "b_items": b_items,
                    })
                    entity_a_sent.extend(it.get("score", 0) for it in a_items if it.get("score") is not None)
                    entity_b_sent.extend(it.get("score", 0) for it in b_items if it.get("score") is not None)

            elif level == "post":
                post_items = [it for it in items if it.get("source_type") == "thread"]
                entities_in = {it.get("entity", "") for it in post_items if it.get("entity")}
                if entity_a in entities_in and entity_b in entities_in:
                    # Qualify by post-level co-mention, but return ALL items for the thread
                    a_items = [it for it in items if it.get("entity") == entity_a]
                    b_items = [it for it in items if it.get("entity") == entity_b]
                    co_threads.append({
                        "source_url": row.source_url,
                        "a_items": a_items, "b_items": b_items,
                    })
                    entity_a_sent.extend(it.get("score", 0) for it in a_items if it.get("score") is not None)
                    entity_b_sent.extend(it.get("score", 0) for it in b_items if it.get("score") is not None)

            elif level == "comment":
                from collections import defaultdict as _dd
                by_comment = _dd(lambda: {"a": [], "b": []})
                for it in items:
                    cid = it.get("comment_id", "")
                    entity = it.get("entity", "")
                    st = it.get("source_type", "")
                    key = cid if cid else ("__thread__" if st == "thread" else "__other__")
                    if entity == entity_a:
                        by_comment[key]["a"].append(it)
                    elif entity == entity_b:
                        by_comment[key]["b"].append(it)
                for cid, groups in by_comment.items():
                    if groups["a"] and groups["b"]:
                        co_threads.append({
                            "source_url": row.source_url,
                            "comment_id": cid,
                            "a_items": groups["a"], "b_items": groups["b"],
                        })
                        entity_a_sent.extend(it.get("score", 0) for it in groups["a"])
                        entity_b_sent.extend(it.get("score", 0) for it in groups["b"])

            elif level == "post+comment":
                from collections import defaultdict as _dd2
                by_unit = _dd2(lambda: {"a": [], "b": []})
                for it in items:
                    entity = it.get("entity", "")
                    st = it.get("source_type", "")
                    cid = it.get("comment_id", "")
                    uid = "__post__" if st == "thread" else (cid if cid else "__other__")
                    if entity == entity_a:
                        by_unit[uid]["a"].append(it)
                    elif entity == entity_b:
                        by_unit[uid]["b"].append(it)
                seen_url = False
                for uid, groups in by_unit.items():
                    if groups["a"] and groups["b"]:
                        co_threads.append({
                            "source_url": row.source_url,
                            "comment_id": uid if uid != "__post__" else "",
                            "a_items": groups["a"], "b_items": groups["b"],
                            "unit": "post" if uid == "__post__" else "comment",
                        })
                        if not seen_url:
                            entity_a_sent.extend(it.get("score", 0) for it in groups["a"])
                            entity_b_sent.extend(it.get("score", 0) for it in groups["b"])
                            seen_url = True
                        else:
                            entity_a_sent.extend(it.get("score", 0) for it in groups["a"])
                            entity_b_sent.extend(it.get("score", 0) for it in groups["b"])

        # Collect topics from co-mentioned threads
        co_urls = {t["source_url"] for t in co_threads}
        topic_counts = {}
        if co_urls:
            topic_rows = session.query(ThreadAnalysisResult).filter_by(
                analysis_run_id=run_id, analysis_type="topic_tagging"
            ).filter(ThreadAnalysisResult.source_url.in_(co_urls)).all()
            for tr in topic_rows:
                res = _safe_parse_result(tr.result_json)
                if not res: continue
                for it in res.get("items") or []:
                    tag = it.get("consolidated_tag") or it.get("tag", "")
                    if tag:
                        topic_counts[tag] = topic_counts.get(tag, 0) + 1

        top_topics = sorted(topic_counts.items(), key=lambda x: -x[1])[:20]
        avg_a = round(sum(entity_a_sent) / len(entity_a_sent), 3) if entity_a_sent else 0
        avg_b = round(sum(entity_b_sent) / len(entity_b_sent), 3) if entity_b_sent else 0

        return {
            "entity_a": entity_a,
            "entity_b": entity_b,
            "level": level,
            "co_mention_count": len(co_threads),
            "threads": [
                {
                    "source_url": t["source_url"],
                    "comment_id": t.get("comment_id", ""),
                    "subreddit": _extract_subreddit(t["source_url"]),
                    "a_context": (t["a_items"][0].get("context", "") if t.get("a_items") else "")[:200],
                    "a_score": t["a_items"][0].get("score") if t.get("a_items") else None,
                    "b_context": (t["b_items"][0].get("context", "") if t.get("b_items") else "")[:200],
                    "b_score": t["b_items"][0].get("score") if t.get("b_items") else None,
                    "a_items": [
                        {"context": it.get("context", "")[:300], "score": it.get("score"),
                         "source_type": it.get("source_type", ""), "comment_id": it.get("comment_id", ""),
                         "author": it.get("author", "")}
                        for it in t.get("a_items", [])
                    ],
                    "b_items": [
                        {"context": it.get("context", "")[:300], "score": it.get("score"),
                         "source_type": it.get("source_type", ""), "comment_id": it.get("comment_id", ""),
                         "author": it.get("author", "")}
                        for it in t.get("b_items", [])
                    ],
                }
                for t in co_threads[:100]
            ],
            "sentiment": {
                entity_a: {"avg_score": avg_a, "count": len(entity_a_sent)},
                entity_b: {"avg_score": avg_b, "count": len(entity_b_sent)},
            },
            "top_topics": [{"topic": t, "count": c} for t, c in top_topics],
        }
    finally:
        session.close()


# -------------------------------------------------------
#  Entity Sentiment Detail + By-Topic
# -------------------------------------------------------

@router.get("/pipeline-entity-sentiment-summary")
def pipeline_entity_sentiment_summary(
    run_id: int = Query(...),
    entity: str = Query(..., description="Primary entity name"),
    source_level: str = Query("post", description="thread|post|comment|all"),
):
    """Overall sentiment summary for a single entity.
    Returns distribution, avg score, top contexts, and sentiment items."""
    session = get_session()
    try:
        rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="entity_sentiment"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()

        scores = []
        label_counts = defaultdict(int)
        contexts = []
        total_items = 0

        level_filter = "thread" if source_level == "post" else source_level

        for row in rows:
            result = _safe_parse_result(row.result_json)
            if not result: continue
            for it in result.get("items") or []:
                if it.get("entity") != entity:
                    continue
                st = it.get("source_type", "")
                if source_level != "all" and st != level_filter:
                    continue
                total_items += 1
                score = it.get("score")
                raw_label = (it.get("sentiment") or "neutral").strip().lower()
                label = (
                    "positive" if "positive" in raw_label else
                    "negative" if "negative" in raw_label else
                    "neutral" if "neutral" in raw_label else
                    "mixed"
                )
                if score is not None:
                    scores.append(score)
                label_counts[label] += 1
                ctx = it.get("context", "")
                if ctx:
                    contexts.append({
                        "context": ctx[:200],
                        "score": score,
                        "sentiment": label,
                        "source_url": row.source_url,
                    })

        avg = round(sum(scores) / len(scores), 3) if scores else 0
        # Split contexts into top-negative and top-positive
        neg_contexts = sorted(
            [c for c in contexts if (c.get("score") or 0) < 0],
            key=lambda c: c.get("score", 0),
        )
        pos_contexts = sorted(
            [c for c in contexts if (c.get("score") or 0) > 0],
            key=lambda c: -c.get("score", 0),
        )

        return {
            "entity": entity,
            "total_items": total_items,
            "avg_score": avg,
            "distribution": [
                {"label": lbl, "count": label_counts.get(lbl, 0)}
                for lbl in ["positive", "negative", "neutral", "mixed"]
                if label_counts.get(lbl, 0) > 0
            ],
            "top_negative": neg_contexts[:20],
            "top_positive": pos_contexts[:20],
            "all_items": [
                {"context": c["context"], "score": c["score"],
                 "sentiment": c["sentiment"], "source_url": c["source_url"]}
                for c in contexts
            ],
        }
    finally:
        session.close()


@router.get("/pipeline-sentiment-by-topic")
def pipeline_sentiment_by_topic(
    run_id: int = Query(...),
    entities: str = Query(..., description="Comma-separated entity names (first is primary)"),
    source_level: str = Query("post", description="thread|post|comment|all"),
    use_consolidated: bool = Query(False, description="Use consolidated_tag when available"),
):
    """Per-topic sentiment breakdown for one or more entities.
    Cross-references entity_sentiment and topic_tagging by source_url.
    Returns topics sorted by primary entity mention count."""
    session = get_session()
    try:
        entity_list = [e.strip() for e in entities.split(",") if e.strip()]
        if not entity_list:
            return []
        primary = entity_list[0]
        level_filter = "thread" if source_level == "post" else source_level

        # Step 1: Build entity sentiment lookup: source_url → {entity → [{score, label}]}
        es_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="entity_sentiment"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()

        url_entity_sent = defaultdict(lambda: defaultdict(list))
        for row in es_rows:
            result = _safe_parse_result(row.result_json)
            if not result: continue
            for it in result.get("items") or []:
                ent = it.get("entity", "")
                if ent not in entity_list:
                    continue
                st = it.get("source_type", "")
                if source_level != "all" and st != level_filter:
                    continue
                score = it.get("score")
                label = it.get("sentiment", "neutral")
                url_entity_sent[row.source_url][ent].append({
                    "score": score, "label": label,
                })

        # Step 2: Build topic lookup: source_url → set of tags
        tt_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="topic_tagging"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()

        url_topics = defaultdict(set)
        for row in tt_rows:
            result = _safe_parse_result(row.result_json)
            if not result: continue
            for it in result.get("items") or []:
                tag = (it.get("consolidated_tag") if use_consolidated else None) or it.get("tag", "")
                if tag:
                    url_topics[row.source_url].add(tag)
            for fc in result.get("flagged_comments") or []:
                topics = (fc.get("consolidated_topics") if use_consolidated else None) or fc.get("topics", [])
                for t in topics:
                    url_topics[row.source_url].add(t)

        # Step 3: Cross-reference — for each topic, aggregate entity sentiment
        # topic → entity → {scores: [], labels: {}}
        topic_entity = defaultdict(lambda: defaultdict(lambda: {"scores": [], "labels": defaultdict(int)}))

        for url, ent_data in url_entity_sent.items():
            tags = url_topics.get(url, set())
            if not tags:
                tags = {"_untagged"}
            for tag in tags:
                for ent, items in ent_data.items():
                    for item in items:
                        if item["score"] is not None:
                            topic_entity[tag][ent]["scores"].append(item["score"])
                        topic_entity[tag][ent]["labels"][item["label"]] += 1

        # Step 4: Build output sorted by primary entity mention count
        out = []
        for topic, ent_data in topic_entity.items():
            primary_data = ent_data.get(primary, {"scores": [], "labels": defaultdict(int)})
            primary_count = sum(primary_data["labels"].values())
            primary_avg = round(sum(primary_data["scores"]) / len(primary_data["scores"]), 3) if primary_data["scores"] else 0

            entry = {
                "topic": topic,
                "primary_count": primary_count,
                "primary_avg_score": primary_avg,
                "primary_distribution": dict(primary_data["labels"]),
                "entities": {},
            }
            for ent in entity_list:
                ed = ent_data.get(ent, {"scores": [], "labels": defaultdict(int)})
                cnt = sum(ed["labels"].values())
                avg = round(sum(ed["scores"]) / len(ed["scores"]), 3) if ed["scores"] else 0
                entry["entities"][ent] = {
                    "avg_score": avg,
                    "count": cnt,
                    **dict(ed["labels"]),
                }
            out.append(entry)

        out.sort(key=lambda x: -x["primary_count"])
        return out
    finally:
        session.close()


@router.get("/pipeline-sentiment-trend")
def pipeline_sentiment_trend(
    run_id: int = Query(...),
    source_level: str = Query("thread", description="thread|poster|comment|all"),
    bucket: str = Query("weekly", description="daily|weekly|monthly"),
    tags: str = Query("", description="Comma-separated topic tags to filter by (only threads with these tags)"),
):
    """Sentiment trend from pipeline ThreadAnalysisResult data. Returns avg score + counts per bucket.
    When dates are unavailable, returns a single aggregate entry with date='aggregate'.
    If tags are provided, only include threads that have at least one matching topic tag."""
    session = get_session()
    try:
        # If tags filter is active, find the set of matching source_urls from topic_tagging results
        allowed_urls = None
        if tags.strip():
            tag_list = [t.strip() for t in tags.split(",") if t.strip()]
            if tag_list:
                allowed_urls = set()
                topic_rows = session.query(ThreadAnalysisResult).filter_by(
                    analysis_run_id=run_id, analysis_type="topic_tagging"
                ).all()
                for tr in topic_rows:
                    res = _safe_parse_result(tr.result_json)
                    if not res: continue
                    for it in res.get("items") or []:
                        # Check both original and consolidated tag
                        if it.get("tag") in tag_list or it.get("consolidated_tag") in tag_list:
                            allowed_urls.add(tr.source_url)
                            break
                    else:
                        # Also check flagged_comments
                        for fc in res.get("flagged_comments") or []:
                            all_topics = fc.get("topics", []) + fc.get("consolidated_topics", [])
                            if any(t in tag_list for t in all_topics):
                                allowed_urls.add(tr.source_url)
                                break

        rows = _pipeline_rows_with_dates(session, run_id, "sentiment")
        daily = defaultdict(lambda: {"scores": [], "counts": defaultdict(int)})
        has_dates = False
        for tar, created_date in rows:
            if allowed_urls is not None and tar.source_url not in allowed_urls:
                continue
            if created_date:
                has_dates = True
                day = _date_to_bucket(str(created_date.date()) if hasattr(created_date, "date") else str(created_date)[:10], bucket)
            else:
                day = "aggregate"
            result = _safe_parse_result(tar.result_json)
            if not result: continue
            for it in result.get("items") or []:
                st = it.get("source_type", "")
                if source_level != "all" and st != source_level:
                    continue
                score = it.get("score")
                label = it.get("label", "neutral")
                if score is not None:
                    daily[day]["scores"].append(score)
                daily[day]["counts"][label] += 1

        out = []
        for day in sorted(daily.keys()):
            d = daily[day]
            avg = sum(d["scores"]) / len(d["scores"]) if d["scores"] else 0
            total = sum(d["counts"].values())
            out.append({"date": day, "avg_score": round(avg, 3), "count": total, **d["counts"]})
        return {"has_dates": has_dates, "data": out}
    finally:
        session.close()


@router.get("/pipeline-topic-trends")
def pipeline_topic_trends(
    run_id: int = Query(...),
    source_level: str = Query("all", description="thread|poster|all"),
    bucket: str = Query("weekly", description="daily|weekly|monthly"),
    use_consolidated: bool = Query(False, description="Use consolidated_tag instead of tag when available"),
):
    """Topic tag trends from pipeline topic_tagging results.
    When dates are unavailable, returns a single aggregate entry.
    If use_consolidated=true, prefers consolidated_tag over original tag."""
    session = get_session()
    try:
        rows = _pipeline_rows_with_dates(session, run_id, "topic_tagging")
        daily = defaultdict(lambda: defaultdict(int))
        has_dates = False
        for tar, created_date in rows:
            if created_date:
                has_dates = True
                day = _date_to_bucket(str(created_date.date()) if hasattr(created_date, "date") else str(created_date)[:10], bucket)
            else:
                day = "aggregate"
            result = _safe_parse_result(tar.result_json)
            if not result: continue
            for it in result.get("items") or []:
                st = it.get("source_type", "")
                if source_level != "all" and st != source_level:
                    continue
                tag = (it.get("consolidated_tag") if use_consolidated else None) or it.get("tag")
                if tag:
                    daily[day][tag] += 1
            # Also count flagged comment topics
            for fc in result.get("flagged_comments") or []:
                topics = (fc.get("consolidated_topics") if use_consolidated else None) or fc.get("topics", [])
                for t in topics:
                    daily[day][t] += 1

        out = []
        for day in sorted(daily.keys()):
            topics = daily[day]
            total = sum(topics.values())
            entry = {"date": day}
            for tag, cnt in topics.items():
                entry[tag] = round(cnt / total * 100, 1) if total else 0
            out.append(entry)
        return {"has_dates": has_dates, "data": out}
    finally:
        session.close()


@router.get("/pipeline-mentions-trend")
def pipeline_mentions_trend(
    run_id: int = Query(...),
    bucket: str = Query("weekly", description="daily|weekly|monthly"),
):
    """Entity mentions over time from pipeline identification results.
    When dates are unavailable, returns a single aggregate entry."""
    session = get_session()
    try:
        rows = _pipeline_rows_with_dates(session, run_id, "identification")
        daily = defaultdict(lambda: defaultdict(int))
        has_dates = False
        for tar, created_date in rows:
            if created_date:
                has_dates = True
                day = _date_to_bucket(str(created_date.date()) if hasattr(created_date, "date") else str(created_date)[:10], bucket)
            else:
                day = "aggregate"
            result = _safe_parse_result(tar.result_json)
            if not result: continue
            for it in result.get("items") or []:
                if it.get("source_type") != "thread":
                    continue
                for e in it.get("entities", []):
                    name = e.get("name", "")
                    mentions = e.get("mentions", 1)
                    daily[day][name] += mentions

        # Also count total threads per bucket using the same date index
        date_index = _build_date_index_for_run(session, run_id)
        all_urls = (
            session.query(ThreadAnalysisResult.source_url)
            .filter_by(analysis_run_id=run_id)
            .distinct()
            .all()
        )
        thread_counts = defaultdict(int)
        for (url,) in all_urls:
            norm = _normalize_reddit_url(url or "")
            ds = date_index.get(norm)
            if ds:
                thread_counts[_date_to_bucket(str(ds)[:10], bucket)] += 1
            else:
                thread_counts["aggregate"] += 1

        out = []
        all_days = sorted(set(list(daily.keys()) + list(thread_counts.keys())))
        for day in all_days:
            entry = {"date": day, "_threads": thread_counts.get(day, 0)}
            entry.update(daily.get(day, {}))
            out.append(entry)
        return {"has_dates": has_dates, "data": out}
    finally:
        session.close()


@router.get("/pipeline-entity-sentiment-trend")
def pipeline_entity_sentiment_trend(
    run_id: int = Query(...),
    source_level: str = Query("thread", description="thread|poster|comment|all"),
    bucket: str = Query("weekly", description="daily|weekly|monthly"),
):
    """Entity-level sentiment over time from pipeline entity_sentiment results.
    When dates are unavailable, returns a single aggregate entry."""
    session = get_session()
    try:
        rows = _pipeline_rows_with_dates(session, run_id, "entity_sentiment")
        daily = defaultdict(lambda: defaultdict(lambda: {"scores": [], "counts": defaultdict(int)}))
        has_dates = False
        for tar, created_date in rows:
            if created_date:
                has_dates = True
                day = _date_to_bucket(str(created_date.date()) if hasattr(created_date, "date") else str(created_date)[:10], bucket)
            else:
                day = "aggregate"
            result = _safe_parse_result(tar.result_json)
            if not result: continue
            for it in result.get("items") or []:
                st = it.get("source_type", "")
                if source_level != "all" and st != source_level:
                    continue
                entity = it.get("entity", "")
                if not entity:
                    continue
                score = it.get("score")
                label = it.get("sentiment", "neutral")
                if score is not None:
                    daily[day][entity]["scores"].append(score)
                daily[day][entity]["counts"][label] += 1

        out = []
        for day in sorted(daily.keys()):
            entry = {"date": day, "entities": {}}
            for entity, data in daily[day].items():
                avg = sum(data["scores"]) / len(data["scores"]) if data["scores"] else 0
                total = sum(data["counts"].values())
                entry["entities"][entity] = {"avg_score": round(avg, 3), "count": total, **data["counts"]}
            out.append(entry)
        return {"has_dates": has_dates, "data": out}
    finally:
        session.close()


# -------------------------------------------------------
#  Co-Mention AI Q&A
# -------------------------------------------------------

from pydantic import BaseModel as _BaseModel


class CoMentionChatRequest(_BaseModel):
    project_id: int
    run_id: int
    question: str
    level: str = "post"
    subreddits: list[str] | None = None
    topics: list[str] | None = None
    use_page_filters: bool = True
    tag_ids: list[int] | None = None
    request_quotes: bool = False
    model: str = "gpt-5.4-mini"


@router.post("/comention-chat")
def comention_chat(req: CoMentionChatRequest):
    """AI Q&A for co-mention analysis.

    Pipeline:
    1. Interpret the question — identify which entity comparisons the user wants
    2. Collect co-mentioned posts/comments matching the filter
    3. Send to LLM for a detailed answer
    4. Store in chat history
    """
    from ...llm.gpt_tools import get_client, run_gpt, parse_json_string
    from ...db.models import Project, CoMentionChat

    # Resolve model
    from ...llm.gpt_config import (
        azure_api, azure_api_mini, azure_api_nano,
        azure_api_5_mini, azure_api_5_4_mini, azure_api_5,
    )
    model_map = {
        "gpt-4.1": azure_api, "gpt-4.1-mini": azure_api_mini,
        "gpt-4.1-nano": azure_api_nano, "gpt-5-mini": azure_api_5_mini,
        "gpt-5.4-mini": azure_api_5_4_mini, "gpt-5.1": azure_api_5,
    }
    api_cfg = model_map.get(req.model, azure_api_5_4_mini)
    client = get_client(api_cfg)
    model_name = api_cfg["deployment"]

    session = get_session()
    try:
        project = session.query(Project).get(req.project_id)
        target = (project.target_company or "").strip() if project else ""
        all_entities = _build_entity_list_from_project(project)
        if not all_entities:
            all_entities = _discover_entities_from_data(session, req.run_id)

        # Step 1: Interpret the question → structured entity filter
        interpret_prompt = (
            f"You are analysing social media co-mention data about these entities: {', '.join(all_entities)}.\n"
            f"The primary/target entity is: {target or all_entities[0] if all_entities else 'unknown'}\n\n"
            f"User question: {req.question}\n\n"
            "Identify which entity comparisons the user wants. Return JSON:\n"
            '{"entities": ["EntityA", "EntityB", ...], "description": "brief interpretation"}\n'
            "If the user says 'vs all' or similar, include all relevant entities. "
            "Always include the entities being compared."
        )
        raw_interpret = run_gpt(client, model_name, [
            {"role": "system", "content": "You interpret user questions about entity co-mention analysis. Return only JSON."},
            {"role": "user", "content": interpret_prompt},
        ], response_type="json", max_tokens=512)
        interpreted = parse_json_string(raw_interpret, client, model_name) if raw_interpret else {}
        filter_entities = interpreted.get("entities", all_entities)
        if not filter_entities:
            filter_entities = all_entities

        # Step 2: Collect co-mention data
        sub_list = req.subreddits if req.use_page_filters and req.subreddits else None
        topic_list = req.topics if req.use_page_filters and req.topics else None
        rows = _load_comention_rows(session, req.run_id, sub_list, topic_list)

        # Tag-based pre-filter
        tag_post_ids = _get_tag_filtered_post_ids(session, req.project_id, req.tag_ids)
        tag_names = _get_tag_names(session, req.project_id, req.tag_ids) if req.tag_ids else []
        if tag_post_ids is not None:
            rows = [r for r in rows if r.raw_post_id in tag_post_ids]

        # Try to load thread content index for full-text lookup
        import re as _re
        def _norm_url(url):
            if not url:
                return ""
            return _re.sub(r'^https?://(old|www|new)\.reddit\.com', '', url).rstrip('/').lower()

        thread_cache = None
        try:
            thread_cache = _build_thread_index(req.project_id, session)
        except Exception:
            pass

        # Build thread-grouped co-mention data for the filtered entities
        thread_blocks = []
        total_excerpts = 0
        url_id_to_url = {}  # for quote verification
        for row in rows:
            result = _safe_parse_result(row.result_json)
            if not result: continue
            items = result.get("items") or []

            if req.level == "thread":
                relevant = [it for it in items if it.get("entity") in filter_entities]
            elif req.level == "post":
                relevant = [it for it in items if it.get("entity") in filter_entities and it.get("source_type") == "thread"]
            else:  # comment
                relevant = [it for it in items if it.get("entity") in filter_entities]

            entities_found = {it.get("entity") for it in relevant}
            if len(entities_found) < 2:
                continue  # Need at least 2 entities co-mentioned

            sub = _extract_subreddit(row.source_url)
            url_id = row.source_url.rstrip("/").split("/")[-1] if row.source_url else ""
            if url_id and row.source_url:
                url_id_to_url[url_id] = row.source_url

            # Group by entity for summary line
            ent_scores = {}
            for it in relevant:
                ent = it.get("entity", "")
                if ent not in ent_scores or abs(it.get("score", 0)) > abs(ent_scores[ent].get("score", 0)):
                    ent_scores[ent] = it

            block_lines = [f"--- Thread [post:{url_id}] (r/{sub}) ---"]
            for ent, best in ent_scores.items():
                block_lines.append(f"  {ent}: score={best.get('score', 0):.2f} ({best.get('sentiment', '')})")

            # Try to get full thread text for richer context
            full_text = None
            if thread_cache:
                thread_data = _get_thread_data(row.source_url, thread_cache, _norm_url)
                if thread_data:
                    parts = []
                    title = thread_data.get("title", "")
                    body = thread_data.get("body") or thread_data.get("selftext", "")
                    if title:
                        parts.append(title)
                    if body:
                        parts.append(body[:500])
                    for c in (thread_data.get("comments") or [])[:10]:
                        c_body = c.get("body", "")
                        if c_body:
                            parts.append(c_body[:300])
                    full_text = "\n".join(parts)

            if full_text:
                block_lines.append(f"  Content:\n{full_text[:1500]}")
            else:
                for it in relevant:
                    ctx = it.get("context", "")[:250]
                    if ctx:
                        block_lines.append(f"  [{it.get('entity')}] — {ctx}")

            thread_blocks.append("\n".join(block_lines))
            total_excerpts += len(relevant)
            if len(thread_blocks) >= 200:
                break

        # Step 3: Generate answer
        thread_data_str = "\n\n".join(thread_blocks[:150])
        tag_notice = f"NOTE: Data is pre-filtered to threads matching topic tag(s): {', '.join(tag_names)}. Your analysis covers ONLY these topics.\n\n" if tag_names else ""
        quote_instructions = QUOTE_INSTRUCTION_BLOCK if req.request_quotes else ""
        answer_prompt = (
            f"You are a senior analyst examining social media co-mention data.\n"
            f"Target company: {target}\n"
            f"Entities in scope: {', '.join(filter_entities)}\n"
            f"Analysis level: {req.level}\n"
            f"Total threads with co-mentions: {len(thread_blocks)}\n"
            f"{tag_notice}"
            f"\nUser question: {req.question}\n\n"
            f"CO-MENTION THREADS (each thread contains mentions of MULTIPLE entities):\n\n"
            f"{thread_data_str}\n\n"
            "Provide a clear, structured answer with key findings. Use bullet points for clarity. "
            "When citing quotes, extract EXACT sentences from the thread content above — "
            "prefer sentences that mention MULTIPLE entities in the same sentence or passage. "
            "If the data is insufficient to answer, say so."
            f"{quote_instructions}"
        )
        answer = run_gpt(client, model_name, [
            {"role": "system", "content": (
                "You are an expert analyst providing insights from social media co-mention data. "
                "Be direct and evidence-based. When asked for quotes, extract verbatim text from "
                "the provided thread content — especially sentences that reference multiple entities."
            )},
            {"role": "user", "content": answer_prompt},
        ], response_type="text", max_tokens=8000)

        if isinstance(answer, dict) and "error" in answer:
            answer = f"Error generating answer: {answer.get('error', 'unknown')}"

        # Verify quotes if requested
        if req.request_quotes and answer and not answer.startswith("Error"):
            answer = _verify_quotes_in_answer(answer, thread_cache, url_id_to_url, _norm_url)

        # Step 4: Store in history
        filters_stored = {
            "entities": filter_entities,
            "subreddits": req.subreddits,
            "topics": req.topics,
            "tag_ids": req.tag_ids,
            "tag_names": tag_names,
            "level": req.level,
            "use_page_filters": req.use_page_filters,
            "interpretation": interpreted.get("description", ""),
            "thread_count": len(thread_blocks),
            "excerpt_count": total_excerpts,
        }
        chat = CoMentionChat(
            project_id=req.project_id,
            analysis_run_id=req.run_id,
            question=req.question,
            filters_json=json_module.dumps(filters_stored, ensure_ascii=False),
            answer=answer or "",
        )
        session.add(chat)
        session.commit()

        return {
            "id": chat.id,
            "question": req.question,
            "interpretation": interpreted,
            "filter_entities": filter_entities,
            "excerpt_count": len(excerpts),
            "answer": answer,
        }
    except Exception as e:
        session.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        session.close()


@router.get("/comention-chat-history")
def comention_chat_history(
    project_id: int = Query(...),
    run_id: int = Query(...),
):
    """Retrieve all co-mention chat Q&A history for a project+run."""
    from ...db.models import CoMentionChat
    session = get_session()
    try:
        chats = session.query(CoMentionChat).filter_by(
            project_id=project_id, analysis_run_id=run_id
        ).order_by(CoMentionChat.created_at.desc()).all()
        return [
            {
                "id": c.id,
                "question": c.question,
                "filters": json_module.loads(c.filters_json) if c.filters_json else {},
                "answer": c.answer,
                "created_at": c.created_at.isoformat() if c.created_at else "",
            }
            for c in chats
        ]
    finally:
        session.close()


# -------------------------------------------------------
#  Co-Mention Pair-Scoped AI Q&A
# -------------------------------------------------------

class CoMentionPairChatRequest(_BaseModel):
    project_id: int
    run_id: int
    entity_a: str
    entity_b: str
    question: str
    level: str = "post"
    subreddits: list[str] | None = None
    topics: list[str] | None = None
    tag_ids: list[int] | None = None
    request_quotes: bool = False
    model: str = "gpt-5.4-mini"


@router.post("/comention-pair-chat")
def comention_pair_chat(req: CoMentionPairChatRequest):
    """AI Q&A scoped to a specific entity pair's co-mentioned threads."""
    from ...llm.gpt_tools import get_client, run_gpt
    from ...db.models import CoMentionPairChat

    from ...llm.gpt_config import (
        azure_api, azure_api_mini, azure_api_nano,
        azure_api_5_mini, azure_api_5_4_mini, azure_api_5,
    )
    model_map = {
        "gpt-4.1": azure_api, "gpt-4.1-mini": azure_api_mini,
        "gpt-4.1-nano": azure_api_nano, "gpt-5-mini": azure_api_5_mini,
        "gpt-5.4-mini": azure_api_5_4_mini, "gpt-5.1": azure_api_5,
    }
    api_cfg = model_map.get(req.model, azure_api_5_4_mini)
    client = get_client(api_cfg)
    model_name = api_cfg["deployment"]

    session = get_session()
    try:
        sub_list = req.subreddits if req.subreddits else None
        topic_list = req.topics if req.topics else None
        rows = _load_comention_rows(session, req.run_id, sub_list, topic_list)

        # Tag-based pre-filter
        tag_post_ids = _get_tag_filtered_post_ids(session, req.project_id, req.tag_ids)
        tag_names = _get_tag_names(session, req.project_id, req.tag_ids) if req.tag_ids else []
        if tag_post_ids is not None:
            rows = [r for r in rows if r.raw_post_id in tag_post_ids]

        # Try to load thread content index for full-text lookup
        import re as _re
        def _norm_url(url):
            if not url:
                return ""
            return _re.sub(r'^https?://(old|www|new)\.reddit\.com', '', url).rstrip('/').lower()

        thread_cache = None
        try:
            thread_cache = _build_thread_index(req.project_id, session)
        except Exception:
            pass

        # Collect thread-grouped data where BOTH entities co-occur
        thread_blocks = []
        total_excerpts = 0
        url_id_to_url = {}  # for quote verification
        for row in rows:
            result = _safe_parse_result(row.result_json)
            if not result:
                continue
            items = result.get("items") or []
            a_items = [it for it in items if it.get("entity") == req.entity_a]
            b_items = [it for it in items if it.get("entity") == req.entity_b]
            if not a_items or not b_items:
                continue

            sub = _extract_subreddit(row.source_url)
            url_id = row.source_url.rstrip("/").split("/")[-1] if row.source_url else ""
            if url_id and row.source_url:
                url_id_to_url[url_id] = row.source_url

            # Build per-entity sentiment summaries
            a_best = max(a_items, key=lambda x: abs(x.get("score", 0)))
            b_best = max(b_items, key=lambda x: abs(x.get("score", 0)))

            block_lines = [f"--- Thread [post:{url_id}] (r/{sub}) ---"]
            block_lines.append(
                f"  {req.entity_a}: score={a_best.get('score', 0):.2f} ({a_best.get('sentiment', '')})"
            )
            block_lines.append(
                f"  {req.entity_b}: score={b_best.get('score', 0):.2f} ({b_best.get('sentiment', '')})"
            )

            # Try to get full thread text for richer context
            full_text = None
            if thread_cache:
                thread_data = _get_thread_data(row.source_url, thread_cache, _norm_url)
                if thread_data:
                    parts = []
                    title = thread_data.get("title", "")
                    body = thread_data.get("body") or thread_data.get("selftext", "")
                    if title:
                        parts.append(title)
                    if body:
                        parts.append(body[:500])
                    for c in (thread_data.get("comments") or [])[:10]:
                        c_body = c.get("body", "")
                        if c_body:
                            parts.append(c_body[:300])
                    full_text = "\n".join(parts)

            if full_text:
                # Use full thread text (truncated to keep within limits)
                block_lines.append(f"  Content:\n{full_text[:1500]}")
            else:
                # Fall back to entity-specific context excerpts
                for it in a_items + b_items:
                    ctx = it.get("context", "")[:250]
                    if ctx:
                        block_lines.append(
                            f"  [{it.get('entity')}] — {ctx}"
                        )

            thread_blocks.append("\n".join(block_lines))
            total_excerpts += len(a_items) + len(b_items)
            if len(thread_blocks) >= 200:
                break

        # Generate answer
        thread_data_str = "\n\n".join(thread_blocks[:150])
        tag_notice = f"NOTE: Data is pre-filtered to threads matching topic tag(s): {', '.join(tag_names)}. Your analysis covers ONLY these topics.\n\n" if tag_names else ""
        quote_instructions = QUOTE_INSTRUCTION_BLOCK if req.request_quotes else ""
        answer_prompt = (
            f"You are a senior analyst examining social media threads where "
            f"'{req.entity_a}' and '{req.entity_b}' are discussed together.\n"
            f"Analysis level: {req.level}\n"
            f"Total threads with co-mentions: {len(thread_blocks)}\n"
            f"{tag_notice}"
            f"\nUser question: {req.question}\n\n"
            f"CO-MENTION THREADS (each thread contains mentions of BOTH entities):\n\n"
            f"{thread_data_str}\n\n"
            "Provide a clear, structured answer with key findings. Use bullet points for clarity. "
            "When citing quotes, extract EXACT sentences from the thread content above — "
            "prefer sentences that mention BOTH entities in the same sentence or passage. "
            "If the data is insufficient to answer, say so."
            f"{quote_instructions}"
        )
        answer = run_gpt(client, model_name, [
            {"role": "system", "content": (
                f"You are an expert analyst examining social media discussions where "
                f"'{req.entity_a}' and '{req.entity_b}' are mentioned together. "
                "Be direct and evidence-based. When asked for quotes, extract verbatim "
                "text from the provided thread content — especially sentences that "
                "reference both entities."
            )},
            {"role": "user", "content": answer_prompt},
        ], response_type="text", max_tokens=8000)

        if isinstance(answer, dict) and "error" in answer:
            answer = f"Error generating answer: {answer.get('error', 'unknown')}"

        # Verify quotes if requested
        if req.request_quotes and answer and not answer.startswith("Error"):
            answer = _verify_quotes_in_answer(answer, thread_cache, url_id_to_url, _norm_url)

        # Store in pair-scoped history
        filters_stored = {
            "subreddits": req.subreddits,
            "topics": req.topics,
            "tag_ids": req.tag_ids,
            "tag_names": tag_names,
            "level": req.level,
            "thread_count": len(thread_blocks),
            "excerpt_count": total_excerpts,
        }
        chat = CoMentionPairChat(
            project_id=req.project_id,
            analysis_run_id=req.run_id,
            entity_a=req.entity_a,
            entity_b=req.entity_b,
            question=req.question,
            filters_json=json_module.dumps(filters_stored, ensure_ascii=False),
            answer=answer or "",
        )
        session.add(chat)
        session.commit()

        return {
            "id": chat.id,
            "question": req.question,
            "entity_a": req.entity_a,
            "entity_b": req.entity_b,
            "thread_count": len(thread_blocks),
            "excerpt_count": total_excerpts,
            "answer": answer,
        }
    except Exception as e:
        session.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        session.close()


@router.get("/comention-pair-chat-history")
def comention_pair_chat_history(
    project_id: int = Query(...),
    run_id: int = Query(...),
    entity_a: str = Query(...),
    entity_b: str = Query(...),
):
    """Retrieve pair-scoped co-mention chat history (matches either direction)."""
    from ...db.models import CoMentionPairChat
    session = get_session()
    try:
        from sqlalchemy import or_, and_
        chats = session.query(CoMentionPairChat).filter(
            CoMentionPairChat.project_id == project_id,
            CoMentionPairChat.analysis_run_id == run_id,
            or_(
                and_(CoMentionPairChat.entity_a == entity_a, CoMentionPairChat.entity_b == entity_b),
                and_(CoMentionPairChat.entity_a == entity_b, CoMentionPairChat.entity_b == entity_a),
            )
        ).order_by(CoMentionPairChat.created_at.desc()).all()
        return [
            {
                "id": c.id,
                "question": c.question,
                "entity_a": c.entity_a,
                "entity_b": c.entity_b,
                "filters": json_module.loads(c.filters_json) if c.filters_json else {},
                "answer": c.answer,
                "created_at": c.created_at.isoformat() if c.created_at else "",
            }
            for c in chats
        ]
    finally:
        session.close()


# -------------------------------------------------------
#  Original Post + Comments by source_url
# -------------------------------------------------------

# Cache: project_id → {normalized_url → {title, body, author, ...}} (full in-memory)
import threading as _threading
_thread_content_cache = {}  # project_id → dict
_thread_content_cache_files = {}  # project_id → set of file paths already indexed
_thread_cache_lock = _threading.Lock()

# Lightweight persistent index: project_id → {normalized_url → (file_path, byte_offset)}
_thread_offset_index = {}  # project_id → dict

def _get_index_path(project_id):
    from ...db.store import DATA_DIR
    return DATA_DIR / "logs" / "meta_analysis" / f"thread_index_{project_id}.json"


def _build_thread_index(project_id, session):
    """Build or update in-memory URL index for a project's staging files.

    First tries to load a persisted offset index from disk (fast).
    Falls back to scanning JSONL staging files (slow first time, then cached).
    """
    import re as _re
    from ...db.store import DATA_DIR
    from ...db.models import ScrapeJob

    def _norm(url):
        if not url:
            return ""
        return _re.sub(r'^https?://(old|www|new)\.reddit\.com', '', url).rstrip('/').lower()

    # If we already have a full in-memory cache, reuse it
    if project_id in _thread_content_cache and _thread_content_cache[project_id]:
        return _thread_content_cache[project_id]

    # Try to load persisted offset index (lightweight)
    if project_id not in _thread_offset_index:
        idx_path = _get_index_path(project_id)
        if idx_path.exists():
            try:
                raw = json_module.loads(idx_path.read_text(encoding="utf-8"))
                _thread_offset_index[project_id] = raw.get("offsets", {})
                _thread_content_cache_files[project_id] = set(raw.get("files", []))
            except Exception:
                _thread_offset_index[project_id] = {}
                _thread_content_cache_files.setdefault(project_id, set())
        else:
            _thread_offset_index[project_id] = {}
            _thread_content_cache_files.setdefault(project_id, set())

    # If we have a persisted offset index, build a lazy wrapper and return it
    if _thread_offset_index.get(project_id):
        if project_id not in _thread_content_cache or not _thread_content_cache[project_id]:
            _thread_content_cache[project_id] = _OffsetBackedCache(project_id)
        return _thread_content_cache[project_id]

    # No persisted index — scan JSONL files and build full in-memory cache
    _thread_content_cache.setdefault(project_id, {})
    _thread_content_cache_files.setdefault(project_id, set())

    cache = _thread_content_cache[project_id]
    if isinstance(cache, _OffsetBackedCache):
        cache = {}
        _thread_content_cache[project_id] = cache
    indexed = _thread_content_cache_files[project_id]

    jobs = session.query(ScrapeJob).filter_by(project_id=project_id).all()
    for job in jobs:
        disc_path = DATA_DIR / "projects" / str(project_id) / "staging" / str(job.id) / "discovered.jsonl"
        disc_str = str(disc_path)
        if disc_str in indexed or not disc_path.exists():
            continue
        try:
            with open(disc_path, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    item = json_module.loads(line)
                    url_norm = _norm(item.get("url", ""))
                    if url_norm and url_norm not in cache:
                        cache[url_norm] = item
        except Exception:
            pass
        indexed.add(disc_str)

    # Overlay fetched.jsonl (has body + comments) — overrides discovered entries
    for job in jobs:
        fetch_path = DATA_DIR / "projects" / str(project_id) / "staging" / str(job.id) / "fetched.jsonl"
        fetch_str = str(fetch_path)
        if fetch_str in indexed or not fetch_path.exists():
            continue
        try:
            with open(fetch_path, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    item = json_module.loads(line)
                    url_norm = _norm(item.get("url", ""))
                    if url_norm:
                        cache[url_norm] = item  # override with richer data
        except Exception:
            pass
        indexed.add(fetch_str)

    # Also scan global staging
    staging_base = DATA_DIR / "staging"
    if staging_base.exists():
        for subdir in staging_base.iterdir():
            if not subdir.is_dir() or subdir.name == "analysis-runs":
                continue
            disc_path = subdir / "discovered.jsonl"
            disc_str = str(disc_path)
            if disc_str in indexed or not disc_path.exists():
                continue
            try:
                with open(disc_path, "r", encoding="utf-8") as f:
                    for line in f:
                        line = line.strip()
                        if not line:
                            continue
                        item = json_module.loads(line)
                        url_norm = _norm(item.get("url", ""))
                        if url_norm and url_norm not in cache:
                            cache[url_norm] = item
            except Exception:
                pass
            indexed.add(disc_str)

    # Overlay global staging fetched.jsonl
    if staging_base.exists():
        for subdir in staging_base.iterdir():
            if not subdir.is_dir() or subdir.name == "analysis-runs":
                continue
            fetch_path = subdir / "fetched.jsonl"
            fetch_str = str(fetch_path)
            if fetch_str in indexed or not fetch_path.exists():
                continue
            try:
                with open(fetch_path, "r", encoding="utf-8") as f:
                    for line in f:
                        line = line.strip()
                        if not line:
                            continue
                        item = json_module.loads(line)
                        url_norm = _norm(item.get("url", ""))
                        if url_norm:
                            cache[url_norm] = item  # override with richer data
            except Exception:
                pass
            indexed.add(fetch_str)

    return cache


def _build_and_persist_offset_index(project_id, session):
    """Scan all JSONL staging files and build a {url → (file, offset)} index.

    Persists the index to disk for fast reload on server restart.
    Returns (offset_dict, file_set, total_threads).
    """
    import re as _re
    from ...db.store import DATA_DIR
    from ...db.models import ScrapeJob

    def _norm(url):
        if not url:
            return ""
        return _re.sub(r'^https?://(old|www|new)\.reddit\.com', '', url).rstrip('/').lower()

    offsets = {}  # normalized_url → [file_path, byte_offset]
    files_indexed = set()

    def _scan_file(disc_path, override=False):
        disc_str = str(disc_path)
        if disc_str in files_indexed or not disc_path.exists():
            return
        try:
            with open(disc_path, "r", encoding="utf-8") as f:
                while True:
                    pos = f.tell()
                    line = f.readline()
                    if not line:
                        break
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        item = json_module.loads(line)
                    except Exception:
                        continue
                    url_norm = _norm(item.get("url", ""))
                    if url_norm and (override or url_norm not in offsets):
                        offsets[url_norm] = [disc_str, pos]
        except Exception:
            pass
        files_indexed.add(disc_str)

    jobs = session.query(ScrapeJob).filter_by(project_id=project_id).all()
    for job in jobs:
        disc_path = DATA_DIR / "projects" / str(project_id) / "staging" / str(job.id) / "discovered.jsonl"
        _scan_file(disc_path)

    staging_base = DATA_DIR / "staging"
    if staging_base.exists():
        for subdir in staging_base.iterdir():
            if not subdir.is_dir() or subdir.name == "analysis-runs":
                continue
            _scan_file(subdir / "discovered.jsonl")

    # Overlay fetched.jsonl files — override discovered entries with richer data (body + comments)
    for job in jobs:
        fetch_path = DATA_DIR / "projects" / str(project_id) / "staging" / str(job.id) / "fetched.jsonl"
        _scan_file(fetch_path, override=True)

    if staging_base.exists():
        for subdir in staging_base.iterdir():
            if not subdir.is_dir() or subdir.name == "analysis-runs":
                continue
            _scan_file(subdir / "fetched.jsonl", override=True)

    # Persist to disk
    idx_path = _get_index_path(project_id)
    idx_path.parent.mkdir(parents=True, exist_ok=True)
    idx_path.write_text(json_module.dumps({
        "project_id": project_id,
        "threads": len(offsets),
        "files": sorted(files_indexed),
        "offsets": offsets,
        "built_at": __import__("datetime").datetime.now(
            tz=__import__("datetime").timezone.utc
        ).isoformat(),
    }, ensure_ascii=False), encoding="utf-8")

    # Update in-memory state
    _thread_offset_index[project_id] = offsets
    _thread_content_cache_files[project_id] = files_indexed
    # Replace any existing full cache with offset-backed one
    _thread_content_cache[project_id] = _OffsetBackedCache(project_id)

    return offsets, files_indexed, len(offsets)


class _OffsetBackedCache:
    """Dict-like object that reads thread data on-demand from JSONL files
    using a persisted {url → (file, byte_offset)} index.
    Behaves like a dict for .get() calls used by the existing code.
    """

    def __init__(self, project_id):
        self._project_id = project_id
        self._hot = {}  # recently accessed items cached in memory

    @property
    def _offsets(self):
        return _thread_offset_index.get(self._project_id, {})

    def get(self, key, default=None):
        # Check hot cache first
        if key in self._hot:
            return self._hot[key]
        offset_entry = self._offsets.get(key)
        if not offset_entry:
            return default
        file_path, byte_offset = offset_entry
        try:
            with open(file_path, "r", encoding="utf-8") as f:
                f.seek(byte_offset)
                line = f.readline()
                if line:
                    item = json_module.loads(line.strip())
                    self._hot[key] = item
                    return item
        except Exception:
            pass
        return default

    def __contains__(self, key):
        return key in self._hot or key in self._offsets

    def __len__(self):
        return len(self._offsets)

    def __bool__(self):
        return bool(self._offsets)


@router.get("/thread-content")
def get_thread_content(
    source_url: str = Query(..., description="Reddit thread URL"),
    project_id: int = Query(..., description="Project ID to search staging data"),
):
    """Return the original post body and comments for a given source_url.

    Priority 1: Staging JSONL offset index (built by meta-analysis for fast
    lookup into fetched/combined JSONL files — the data the analysis was built on).
    Priority 2: RawPost + on-disk JSON file (individual scrape output).
    """
    import os
    import re as _re

    def _norm_url(url):
        if not url:
            return ""
        return _re.sub(r'^https?://(old|www|new)\.reddit\.com', '', url).rstrip('/').lower()

    target_path = _norm_url(source_url)
    if not target_path:
        return {"found": False, "title": "", "body": "", "comments": []}

    session = get_session()
    try:
        # Priority 1: Staging JSONL offset index (fetched/combined — built by meta-analysis)
        cache = _build_thread_index(project_id, session)
        item = cache.get(target_path)

        if item and (item.get("body") or item.get("comments")):
            comments = []
            for c in item.get("comments", []):
                comments.append({
                    "comment_id": c.get("comment_id") or c.get("id", ""),
                    "parent_id": c.get("parent_id", ""),
                    "author": c.get("author", ""),
                    "body": c.get("body", ""),
                    "score": c.get("score", 0),
                    "depth": c.get("depth", 0),
                    "created_date": c.get("created_date", ""),
                })
            return {
                "found": True,
                "title": item.get("title", ""),
                "body": item.get("body", ""),
                "author": item.get("author", ""),
                "subreddit": item.get("subreddit", ""),
                "score": item.get("score"),
                "num_comments": item.get("num_comments"),
                "source_created_date": item.get("source_created_date"),
                "comments": comments,
            }

        # Priority 2: RawPost + on-disk JSON file (individual scrape output)
        post = session.query(RawPost).filter_by(source_url=source_url).first()
        if not post:
            path = target_path
            candidates = session.query(RawPost).filter(
                RawPost.source_url.like(f'%{path}') |
                RawPost.source_url.like(f'%{path}/')
            ).all()
            if candidates:
                post = candidates[0]

        if post:
            result = {
                "found": True,
                "title": post.title or "",
                "body": post.snippet or "",
                "author": post.author or "",
                "subreddit": post.subreddit or "",
                "score": post.score,
                "num_comments": post.num_comments,
                "source_created_date": str(post.source_created_date) if post.source_created_date else None,
                "comments": [],
            }
            if post.file_path:
                try:
                    base_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(__file__))))
                    full_path = os.path.join(base_dir, post.file_path)
                    if os.path.exists(full_path):
                        with open(full_path, "r", encoding="utf-8") as f:
                            raw_data = json_module.load(f)
                        if raw_data.get("body"):
                            result["body"] = raw_data["body"]
                        if raw_data.get("title"):
                            result["title"] = raw_data["title"]
                        for c in raw_data.get("comments", []):
                            result["comments"].append({
                                "comment_id": c.get("id") or c.get("comment_id", ""),
                                "parent_id": c.get("parent_id", ""),
                                "author": c.get("author", ""),
                                "body": c.get("body", ""),
                                "score": c.get("score", 0),
                                "depth": c.get("depth", 0),
                                "created_date": c.get("created_date") or c.get("created_utc", ""),
                            })
                except Exception:
                    pass
            return result

        return {"found": False, "title": "", "body": "", "comments": []}
    finally:
        session.close()


# ---------------------------------------------------------------------------
# Dimension Analysis endpoints
# ---------------------------------------------------------------------------

def _iter_dimension_entries(dim: dict):
    """Yield (entity, score, evidence) from a dimension entry.

    Handles both schemas:
      New: dim has "entity" + "entity_score" fields (one entry per entity)
      Old: dim has "entity_scores" dict (multiple entities per entry)
    """
    # New schema: single entity per entry
    ent = dim.get("entity")
    if ent:
        sc = dim.get("entity_score")
        if sc is None:
            # Fallback: check entity_scores for this entity
            es = dim.get("entity_scores")
            if isinstance(es, dict):
                sc = es.get(ent)
        if sc is not None and isinstance(sc, (int, float)):
            yield (ent, float(sc), dim.get("evidence", ""))
        return
    # Old schema: entity_scores dict
    es = dim.get("entity_scores")
    if not isinstance(es, dict):
        return
    evidence = dim.get("evidence", "")
    for ent_name, sc in es.items():
        if sc is not None and isinstance(sc, (int, float)):
            yield (ent_name, float(sc), evidence)


@router.get("/dimension-summary")
def dimension_summary(
    run_id: int = Query(...),
    project_id: int = Query(None, description="Project id — used to filter & order entities"),
    subreddits: str = Query(None, description="Comma-separated subreddit filter"),
    topics: str = Query(None, description="Comma-separated topic filter"),
):
    """Aggregate dimension scores across all threads.

    Returns per-dimension × per-entity matrix with sentiment stats.
    entity_scores values are on the -1…+1 sentiment scale.
    Rows without entity_scores are skipped.
    When project_id is given, only configured entities are returned (target first).
    """
    from ...db.models import Project

    session = get_session()
    try:
        # Resolve configured entities (target first)
        configured_entities: list[str] | None = None
        target_company = ""
        if project_id:
            project = session.query(Project).get(project_id)
            if project:
                target_company = (project.target_company or "").strip()
                configured_entities = _build_entity_list_from_project(project) or None

        sub_list = [s.strip() for s in subreddits.split(",")] if subreddits else None
        topic_list = [t.strip() for t in topics.split(",")] if topics else None

        # Load dimension rows — only fetch columns we need (avoids full ORM hydration)
        q = session.query(
            ThreadAnalysisResult.result_json,
            ThreadAnalysisResult.source_url,
        ).filter_by(
            analysis_run_id=run_id, analysis_type="dimension",
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == ""),
            ThreadAnalysisResult.result_json.isnot(None),
        )
        rows = q.all()

        # Optional subreddit / topic filtering
        if sub_list or topic_list:
            url_set = None
            if sub_list:
                url_set = {
                    r.source_url for r in rows
                    if _extract_subreddit(r.source_url) in sub_list
                }
            if topic_list:
                tag_urls = set()
                topic_rows = session.query(ThreadAnalysisResult).filter_by(
                    analysis_run_id=run_id, analysis_type="topic_tagging",
                ).filter(
                    ThreadAnalysisResult.result_json.isnot(None),
                ).all()
                for tr in topic_rows:
                    try:
                        res = _safe_parse_result(tr.result_json)
                        tags = {it.get("tag") or it.get("consolidated_tag") for it in res.get("items") or []}
                        if tags & set(topic_list):
                            tag_urls.add(tr.source_url)
                    except Exception:
                        pass
                if url_set is not None:
                    url_set &= tag_urls
                else:
                    url_set = tag_urls
            if url_set is not None:
                rows = [r for r in rows if r.source_url in url_set]

        # Check consolidated dims flag
        from ...db.models import AnalysisRun as _ARSum
        use_consolidated = False
        run_obj = session.query(_ARSum).get(run_id)
        if run_obj and getattr(run_obj, "has_consolidated_dims", 0):
            use_consolidated = True

        # Aggregate: dim_name -> entity -> running stats + scores list
        dim_entity_stats: dict[str, dict[str, dict]] = {}  # {dim: {ent: {sum, count, pos, neg, scores}}}
        dim_thread_count: dict[str, int] = {}
        all_entities: set[str] = set()

        for row in rows:
            result = _safe_parse_result(row.result_json)
            if not result:
                continue
            for dim in (result.get("dimensions") or []):
                if not isinstance(dim, dict):
                    continue
                # Use consolidated_name when available
                if use_consolidated and "consolidated_name" in dim:
                    name = dim["consolidated_name"]
                    if not name:
                        continue  # skip OMIT'd dims
                else:
                    name = dim.get("name", "")
                if not name:
                    continue
                for ent, sc, _ev in _iter_dimension_entries(dim):
                    if sc == 0 and not dim.get("relevant"):
                        continue  # skip irrelevant (score=0) entries
                    if configured_entities is not None and ent not in configured_entities:
                        continue
                    all_entities.add(ent)
                    if name not in dim_entity_stats:
                        dim_entity_stats[name] = {}
                        dim_thread_count[name] = 0
                    dim_thread_count[name] += 1
                    s = dim_entity_stats[name].setdefault(ent, {"sum": 0.0, "count": 0, "pos": 0, "neg": 0, "scores": []})
                    s["sum"] += sc
                    s["count"] += 1
                    s["scores"].append(round(sc, 3))
                    if sc > 0:
                        s["pos"] += 1
                    elif sc < 0:
                        s["neg"] += 1

        # Build entity order: target first, then configured order, then any remaining sorted
        if configured_entities:
            entities_sorted = [e for e in configured_entities if e in all_entities]
            # Add any leftover entities not in configured list (shouldn't happen with filter above)
            for e in sorted(all_entities):
                if e not in entities_sorted:
                    entities_sorted.append(e)
        else:
            entities_sorted = sorted(all_entities)
        dimensions = []
        for dim_name in sorted(dim_entity_stats.keys()):
            entity_data = {}
            for ent in entities_sorted:
                s = dim_entity_stats[dim_name].get(ent)
                if not s or s["count"] == 0:
                    continue
                n = s["count"]
                avg = s["sum"] / n
                neu = n - s["pos"] - s["neg"]
                entity_data[ent] = {
                    "avg": round(avg, 3),
                    "count": n,
                    "pct_positive": round(100 * s["pos"] / n, 1),
                    "pct_negative": round(100 * s["neg"] / n, 1),
                    "pct_neutral": round(100 * neu / n, 1),
                    "scores": s["scores"],
                }
            dimensions.append({
                "name": dim_name,
                "threads": dim_thread_count[dim_name],
                "entities": entity_data,
            })

        return {
            "entities": entities_sorted,
            "target_company": target_company,
            "dimensions": dimensions,
            "total_threads": len({r.source_url for r in rows}),
        }
    finally:
        session.close()


@router.get("/dimension-threads")
def dimension_threads(
    run_id: int = Query(...),
    dimension: str = Query(..., description="Dimension name"),
    entity: str = Query(None, description="Optional entity filter"),
    limit: int = Query(50),
    offset: int = Query(0),
):
    """Return thread-level detail for a specific dimension.

    Each result includes evidence, entity_scores, and source_url.
    """
    session = get_session()
    try:
        # Check consolidated dims flag
        from ...db.models import AnalysisRun as _ARThreads
        use_consolidated = False
        run_obj = session.query(_ARThreads).get(run_id)
        if run_obj and getattr(run_obj, "has_consolidated_dims", 0):
            use_consolidated = True

        rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="dimension",
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == ""),
            ThreadAnalysisResult.result_json.isnot(None),
        ).all()

        results = []
        for row in rows:
            try:
                result = _safe_parse_result(row.result_json)
            except Exception:
                continue
            for dim in result.get("dimensions") or []:
                if not isinstance(dim, dict):
                    continue
                # Resolve dimension name for consolidated data
                if use_consolidated and "consolidated_name" in dim:
                    dim_name = dim["consolidated_name"]
                    if not dim_name:
                        continue
                else:
                    dim_name = dim.get("name", "")
                if dim_name != dimension:
                    continue
                # Build entity_scores from both schemas
                entry_scores = {}
                for ent_name, sc, ev in _iter_dimension_entries(dim):
                    if sc == 0 and not dim.get("relevant"):
                        continue
                    entry_scores[ent_name] = sc
                if entity:
                    if entity not in entry_scores:
                        continue  # skip threads where entity is absent or irrelevant
                evidence = dim.get("evidence", "")
                # New schema: if dim has "entity", evidence is already entity-specific
                if dim.get("entity") and entity and entity == dim.get("entity"):
                    evidence = dim.get("evidence", "")
                results.append({
                    "source_url": row.source_url,
                    "evidence": evidence,
                    "entity_scores": entry_scores,
                    "score": dim.get("score") or dim.get("entity_score"),
                    "subreddit": _extract_subreddit(row.source_url),
                })

        # Sort by entity score if filtered, else by source_url
        if entity:
            results.sort(key=lambda r: r["entity_scores"].get(entity, 0))
        else:
            results.sort(key=lambda r: r["source_url"])

        return {
            "dimension": dimension,
            "total": len(results),
            "items": results[offset:offset + limit],
        }
    finally:
        session.close()


# ---------------------------------------------------------------------------
# Dimension AI Q&A (Chat)
# ---------------------------------------------------------------------------

class DimensionChatRequest(_BaseModel):
    project_id: int
    run_id: int
    question: str
    tag_ids: list[int] | None = None
    request_quotes: bool = False
    model: str = "gpt-5.4-mini"


@router.post("/dimension-chat")
def dimension_chat(req: DimensionChatRequest):
    """AI Q&A for dimension analysis — similar to co-mention chat.

    Collects dimension evidence across all dimensions/entities, sends to LLM.
    Requires the LLM to cite post IDs so users can verify.
    """
    from ...llm.gpt_tools import get_client, run_gpt, parse_json_string
    from ...llm.gpt_config import (
        azure_api, azure_api_mini, azure_api_nano,
        azure_api_5_mini, azure_api_5_4_mini, azure_api_5,
    )
    from ...db.models import Project, DimensionChat

    model_map = {
        "gpt-4.1": azure_api, "gpt-4.1-mini": azure_api_mini,
        "gpt-4.1-nano": azure_api_nano, "gpt-5-mini": azure_api_5_mini,
        "gpt-5.4-mini": azure_api_5_4_mini, "gpt-5.1": azure_api_5,
    }
    api_cfg = model_map.get(req.model, azure_api_5_4_mini)
    client = get_client(api_cfg)
    model_name = api_cfg["deployment"]

    session = get_session()
    try:
        project = session.query(Project).get(req.project_id)
        target = (project.target_company or "").strip() if project else ""
        all_entities = _build_entity_list_from_project(project)
        if not all_entities:
            all_entities = _discover_entities_from_data(session, req.run_id)

        # Load all dimension results
        q = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=req.run_id, analysis_type="dimension",
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == ""),
            ThreadAnalysisResult.result_json.isnot(None),
        )
        # Tag-based pre-filter
        tag_post_ids = _get_tag_filtered_post_ids(session, req.project_id, req.tag_ids)
        tag_names = _get_tag_names(session, req.project_id, req.tag_ids) if req.tag_ids else []
        if tag_post_ids is not None:
            q = q.filter(ThreadAnalysisResult.raw_post_id.in_(tag_post_ids))
        rows = q.all()

        # Check if dimension consolidation has been applied
        from ...db.models import AnalysisRun as _ARChat
        use_consolidated = False
        run_obj = session.query(_ARChat).get(req.run_id)
        if run_obj and getattr(run_obj, "has_consolidated_dims", 0):
            use_consolidated = True

        # Build thread content index for full-text lookup
        import re as _re
        def _norm_url(url):
            if not url:
                return ""
            return _re.sub(r'^https?://(old|www|new)\.reddit\.com', '', url).rstrip('/').lower()

        thread_cache = None
        try:
            thread_cache = _build_thread_index(req.project_id, session)
        except Exception:
            pass

        # Collect excerpts with entity scores and source references
        excerpts = []
        dim_names = set()
        seen_urls = set()  # track URLs for full-text blocks
        url_dim_data = {}  # url -> list of dimension summary lines
        for row in rows:
            try:
                result = _safe_parse_result(row.result_json)
            except Exception:
                continue
            for dim in result.get("dimensions") or []:
                # Use consolidated_name when available
                if use_consolidated and "consolidated_name" in dim:
                    name = dim["consolidated_name"]
                    if not name:
                        continue  # skip omitted dims
                else:
                    name = dim.get("name", "")
                if not name:
                    continue
                dim_names.add(name)
                ev = dim.get("evidence", "")
                if not ev:
                    continue
                # Build entity score summary from both schemas
                score_parts = []
                for ent, sc, _e in _iter_dimension_entries(dim):
                    if sc != 0 and ent in all_entities:
                        score_parts.append(f"{ent}={sc:+.1f}")
                url_id = row.source_url.rstrip("/").split("/")[-1] if row.source_url else ""
                # Extract max |score| for this excerpt for ranking
                max_abs = max((abs(sc2) for _e2, sc2, _ev2 in _iter_dimension_entries(dim) if _e2 in all_entities), default=0)
                excerpts.append({
                    "text": f"[dim:{name}] [post:{url_id}] [{', '.join(score_parts)}] {ev[:250]}",
                    "abs_score": max_abs,
                    "source_url": row.source_url or "",
                    "url_id": url_id,
                })
                # Accumulate per-URL dimension summary
                if row.source_url:
                    url_dim_data.setdefault(row.source_url, []).append(
                        f"  [dim:{name}] [{', '.join(score_parts)}] {ev[:200]}"
                    )

        # Sort by |score| descending so strongest sentiments come first, then take top 1000
        excerpts.sort(key=lambda x: x["abs_score"], reverse=True)
        excerpt_texts = [e["text"] for e in excerpts[:1000]]

        # Build url_id → source_url map for quote verification
        url_id_to_url = {}
        for exc in excerpts:
            uid = exc.get("url_id", "")
            surl = exc.get("source_url", "")
            if uid and surl:
                url_id_to_url[uid] = surl

        # Build thread-grouped blocks with full text for top threads
        thread_blocks = []
        for exc in excerpts:
            url = exc.get("source_url", "")
            if not url or url in seen_urls:
                continue
            seen_urls.add(url)
            url_id = exc["url_id"]

            block_lines = [f"--- Thread [post:{url_id}] ---"]
            # Add dimension score summaries for this thread
            for dl in (url_dim_data.get(url) or [])[:10]:
                block_lines.append(dl)

            # Try to get full thread text
            thread_data = _get_thread_data(url, thread_cache, _norm_url)
            if thread_data:
                    parts = []
                    title = thread_data.get("title", "")
                    body = thread_data.get("body") or thread_data.get("selftext", "")
                    if title:
                        parts.append(f"Title: {title}")
                    if body:
                        parts.append(f"Post: {body[:800]}")
                    for c in (thread_data.get("comments") or [])[:8]:
                        c_body = c.get("body", "")
                        if c_body:
                            parts.append(f"Comment: {c_body[:400]}")
                    if parts:
                        block_lines.append("  Full text:\n" + "\n".join(parts))

            thread_blocks.append("\n".join(block_lines))
            if len(thread_blocks) >= 120:
                break

        # Step 1: Interpret the question
        interpret_prompt = (
            f"Entities: {', '.join(all_entities)}. Target: {target}.\n"
            f"Dimensions: {', '.join(sorted(dim_names))}\n"
            f"User question: {req.question}\n\n"
            "Identify entities and dimensions the user is asking about. Return JSON:\n"
            '{"entities": [...], "dimensions": [...], "description": "brief interpretation"}\n'
            "Include all relevant entities/dimensions. If user says 'all', include everything."
        )
        raw_interpret = run_gpt(client, model_name, [
            {"role": "system", "content": "You interpret user questions about dimension analysis. Return only JSON."},
            {"role": "user", "content": interpret_prompt},
        ], response_type="json", max_tokens=512)
        interpreted = parse_json_string(raw_interpret, client, model_name) if raw_interpret else {}

        # Step 2: Generate answer
        tag_notice = f"NOTE: Data is pre-filtered to threads matching topic tag(s): {', '.join(tag_names)}. Your analysis covers ONLY these topics.\n\n" if tag_names else ""
        quote_instructions = QUOTE_INSTRUCTION_BLOCK if req.request_quotes else ""
        thread_data_str = "\n\n".join(thread_blocks[:100])
        answer_prompt = (
            f"You are a senior analyst examining dimension analysis from social media data.\n"
            f"Target company: {target}\n"
            f"Entities: {', '.join(all_entities)}\n"
            f"Dimensions: {', '.join(sorted(dim_names))}\n"
            f"Total excerpts: {len(excerpt_texts)}\n"
            f"{tag_notice}"
            f"\nUser question: {req.question}\n\n"
            f"DIMENSION SCORE SUMMARIES (sorted by relevance):\n" + "\n".join(excerpt_texts[:500]) + "\n\n"
            f"FULL THREAD TEXT (use these for verbatim quotes):\n{thread_data_str}\n\n"
            "Provide a clear, structured answer with key findings.\n"
            "IMPORTANT: Reference specific post IDs using [post:ID] format.\n"
            "When the user asks for quotes, provide VERBATIM text from the Full Thread Text sections above.\n"
            "Use bullet points for clarity. Be evidence-based."
            f"{quote_instructions}"
        )
        answer = run_gpt(client, model_name, [
            {"role": "system", "content": "You are an expert analyst providing insights from dimension analysis data. "
             "Be direct, evidence-based, and always cite post IDs. "
             "You have access to full verbatim post text — use it to provide exact quotes when asked."},
            {"role": "user", "content": answer_prompt},
        ], response_type="text", max_tokens=8000)

        if isinstance(answer, dict) and "error" in answer:
            answer = f"Error: {answer.get('error', 'unknown')}"

        # Verify quotes if requested
        if req.request_quotes and answer and not answer.startswith("Error"):
            answer = _verify_quotes_in_answer(answer, thread_cache, url_id_to_url, _norm_url)

        # Step 3: Store in history
        chat = DimensionChat(
            project_id=req.project_id,
            analysis_run_id=req.run_id,
            question=req.question,
            filters_json=json_module.dumps({
                "interpretation": interpreted.get("description", ""),
                "excerpt_count": len(excerpt_texts),
                "tag_ids": req.tag_ids,
                "tag_names": tag_names,
            }, ensure_ascii=False),
            answer=answer or "",
        )
        session.add(chat)
        session.commit()

        return {
            "id": chat.id,
            "question": req.question,
            "interpretation": interpreted,
            "excerpt_count": len(excerpt_texts),
            "answer": answer,
        }
    except Exception as e:
        session.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        session.close()


@router.get("/dimension-chat-history")
def dimension_chat_history(
    project_id: int = Query(...),
    run_id: int = Query(None),
):
    """Return dimension chat history."""
    from ...db.models import DimensionChat

    session = get_session()
    try:
        q = session.query(DimensionChat).filter_by(project_id=project_id)
        if run_id:
            q = q.filter_by(analysis_run_id=run_id)
        chats = q.order_by(DimensionChat.created_at.desc()).limit(50).all()
        return [
            {
                "id": c.id,
                "question": c.question,
                "answer": c.answer,
                "created_at": str(c.created_at) if c.created_at else None,
            }
            for c in chats
        ]
    finally:
        session.close()


# ---------------------------------------------------------------------------
# Dimension Cell-Scoped Chat (specific dimension × entity)
# ---------------------------------------------------------------------------

class DimensionCellChatRequest(_BaseModel):
    project_id: int
    run_id: int
    dimension: str
    entity: str
    question: str
    tag_ids: list[int] | None = None
    request_quotes: bool = False
    model: str = "gpt-5.4-mini"


@router.post("/dimension-cell-chat")
def dimension_cell_chat(req: DimensionCellChatRequest):
    """AI Q&A scoped to a specific dimension × entity cell.

    Collects only evidence for the given dimension+entity, sends to LLM.
    Results are persisted for later review.
    """
    from ...llm.gpt_tools import get_client, run_gpt
    from ...db.models import DimensionCellChat

    from ...llm.gpt_config import (
        azure_api, azure_api_mini, azure_api_nano,
        azure_api_5_mini, azure_api_5_4_mini, azure_api_5,
    )
    model_map = {
        "gpt-4.1": azure_api, "gpt-4.1-mini": azure_api_mini,
        "gpt-4.1-nano": azure_api_nano, "gpt-5-mini": azure_api_5_mini,
        "gpt-5.4-mini": azure_api_5_4_mini, "gpt-5.1": azure_api_5,
    }
    api_cfg = model_map.get(req.model, azure_api_5_4_mini)
    client = get_client(api_cfg)
    model_name = api_cfg["deployment"]

    session = get_session()
    try:
        # Load dimension results
        q = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=req.run_id, analysis_type="dimension",
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == ""),
            ThreadAnalysisResult.result_json.isnot(None),
        )
        # Tag-based pre-filter
        tag_post_ids = _get_tag_filtered_post_ids(session, req.project_id, req.tag_ids)
        tag_names = _get_tag_names(session, req.project_id, req.tag_ids) if req.tag_ids else []
        if tag_post_ids is not None:
            q = q.filter(ThreadAnalysisResult.raw_post_id.in_(tag_post_ids))
        rows = q.all()

        # Check for consolidated dims
        from ...db.models import AnalysisRun as _ARCellChat
        use_consolidated = False
        run_obj = session.query(_ARCellChat).get(req.run_id)
        if run_obj and getattr(run_obj, "has_consolidated_dims", 0):
            use_consolidated = True

        # Build thread content index for full-text lookup
        import re as _re
        def _norm_url(url):
            if not url:
                return ""
            return _re.sub(r'^https?://(old|www|new)\.reddit\.com', '', url).rstrip('/').lower()

        thread_cache = None
        try:
            thread_cache = _build_thread_index(req.project_id, session)
        except Exception:
            pass

        # Collect excerpts for this specific dimension × entity cell
        excerpts = []
        for row in rows:
            try:
                result = _safe_parse_result(row.result_json)
            except Exception:
                continue
            for dim in result.get("dimensions") or []:
                if use_consolidated and "consolidated_name" in dim:
                    name = dim["consolidated_name"]
                else:
                    name = dim.get("name", "")
                if not name or name != req.dimension:
                    continue
                for ent, sc, ev in _iter_dimension_entries(dim):
                    if ent != req.entity or not ev:
                        continue
                    url_id = row.source_url.rstrip("/").split("/")[-1] if row.source_url else ""
                    excerpts.append({
                        "text": f"[post:{url_id}] [score:{sc:+.1f}] {ev[:300]}",
                        "abs_score": abs(sc),
                        "source_url": row.source_url or "",
                        "url_id": url_id,
                    })

        # Sort by |score| descending so strongest sentiments come first, take top 1000
        excerpts.sort(key=lambda x: x["abs_score"], reverse=True)
        excerpt_texts = [e["text"] for e in excerpts[:1000]]

        # Build url_id → source_url map for quote verification
        url_id_to_url = {}
        for exc in excerpts:
            uid = exc.get("url_id", "")
            surl = exc.get("source_url", "")
            if uid and surl:
                url_id_to_url[uid] = surl

        # Build thread-grouped blocks with full text
        thread_blocks = []
        seen_urls = set()
        for exc in excerpts:
            url = exc.get("source_url", "")
            if not url or url in seen_urls:
                continue
            seen_urls.add(url)
            url_id = exc["url_id"]

            block_lines = [f"--- Thread [post:{url_id}] ---"]
            block_lines.append(f"  Score summary: {exc['text']}")

            if True:
                thread_data = _get_thread_data(url, thread_cache, _norm_url)
                if thread_data:
                    parts = []
                    title = thread_data.get("title", "")
                    body = thread_data.get("body") or thread_data.get("selftext", "")
                    if title:
                        parts.append(f"Title: {title}")
                    if body:
                        parts.append(f"Post: {body[:1000]}")
                    for c in (thread_data.get("comments") or [])[:10]:
                        c_body = c.get("body", "")
                        if c_body:
                            parts.append(f"Comment: {c_body[:500]}")
                    if parts:
                        block_lines.append("  Full text:\n" + "\n".join(parts))

            thread_blocks.append("\n".join(block_lines))
            if len(thread_blocks) >= 80:
                break

        # Generate answer
        tag_notice = f"NOTE: Data is pre-filtered to threads matching topic tag(s): {', '.join(tag_names)}. Your analysis covers ONLY these topics.\n\n" if tag_names else ""
        quote_instructions = QUOTE_INSTRUCTION_BLOCK if req.request_quotes else ""
        thread_data_str = "\n\n".join(thread_blocks[:60])
        answer_prompt = (
            f"You are a senior analyst examining social media discussions about "
            f"'{req.entity}' specifically in the context of '{req.dimension}'.\n"
            f"Total excerpts: {len(excerpt_texts)}\n"
            f"{tag_notice}"
            f"\nUser question: {req.question}\n\n"
            f"EVIDENCE SUMMARIES (sorted by relevance — strongest sentiments first):\n" + "\n".join(excerpt_texts[:500]) + "\n\n"
            f"FULL THREAD TEXT (use these for verbatim quotes):\n{thread_data_str}\n\n"
            "Provide a clear, structured answer with key findings.\n"
            "IMPORTANT: Reference specific post IDs using [post:ID] format.\n"
            "When the user asks for quotes, provide VERBATIM text from the Full Thread Text sections above.\n"
            "Use bullet points for clarity. Be evidence-based."
            f"{quote_instructions}"
        )
        answer = run_gpt(client, model_name, [
            {"role": "system", "content": (
                f"You are an expert analyst examining social media discussions about "
                f"'{req.entity}' in the context of the '{req.dimension}' dimension. "
                "Be direct, evidence-based, and always cite post IDs. "
                "You have access to full verbatim post text \u2014 use it to provide exact quotes when asked."
            )},
            {"role": "user", "content": answer_prompt},
        ], response_type="text", max_tokens=8000)

        if isinstance(answer, dict) and "error" in answer:
            answer = f"Error: {answer.get('error', 'unknown')}"

        # Verify quotes if requested
        if req.request_quotes and answer and not answer.startswith("Error"):
            answer = _verify_quotes_in_answer(answer, thread_cache, url_id_to_url, _norm_url)

        # Store in history
        chat = DimensionCellChat(
            project_id=req.project_id,
            analysis_run_id=req.run_id,
            dimension=req.dimension,
            entity=req.entity,
            question=req.question,
            filters_json=json_module.dumps({
                "excerpt_count": len(excerpt_texts),
            }, ensure_ascii=False),
            answer=answer or "",
        )
        session.add(chat)
        session.commit()

        return {
            "id": chat.id,
            "question": req.question,
            "dimension": req.dimension,
            "entity": req.entity,
            "excerpt_count": len(excerpt_texts),
            "answer": answer,
        }
    except Exception as e:
        session.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        session.close()


@router.get("/dimension-cell-chat-history")
def dimension_cell_chat_history(
    project_id: int = Query(...),
    run_id: int = Query(...),
    dimension: str = Query(...),
    entity: str = Query(...),
):
    """Retrieve chat history for a specific dimension × entity cell."""
    from ...db.models import DimensionCellChat
    session = get_session()
    try:
        chats = session.query(DimensionCellChat).filter_by(
            project_id=project_id,
            analysis_run_id=run_id,
            dimension=dimension,
            entity=entity,
        ).order_by(DimensionCellChat.created_at.desc()).limit(50).all()
        return [
            {
                "id": c.id,
                "question": c.question,
                "answer": c.answer,
                "created_at": c.created_at.isoformat() if c.created_at else "",
            }
            for c in chats
        ]
    finally:
        session.close()


# ---------------------------------------------------------------------------
# Dimension Pairwise Entity Comparison
# ---------------------------------------------------------------------------

class DimensionPairCompareRequest(_BaseModel):
    project_id: int
    run_id: int
    dimension: str
    entity_a: str
    entity_b: str
    prompt: str = ""
    model: str = "gpt-5.4-mini"
    force: bool = False


def _dim_pair_key(dimension: str, entity_a: str, entity_b: str) -> str:
    """Canonical key for a dimension pair comparison (alphabetical entity order)."""
    a, b = sorted([entity_a, entity_b])
    return f"{dimension}|||{a}|||{b}"


def _load_dim_pair_cache(run_id: int) -> dict:
    """Load persisted dimension pair comparisons from disk."""
    path = DATA_DIR / "logs" / "meta_analysis" / str(run_id) / "dimension_pair_comparisons.json"
    if not path.exists():
        return {}
    try:
        items = json_module.loads(path.read_text(encoding="utf-8"))
        return {it["key"]: it for it in items}
    except Exception:
        return {}


def _save_dim_pair_cache(run_id: int, cache: dict):
    """Save dimension pair comparisons to disk."""
    path = DATA_DIR / "logs" / "meta_analysis" / str(run_id) / "dimension_pair_comparisons.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json_module.dumps(list(cache.values()), ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


@router.get("/dimension-pair-comparisons")
def get_dimension_pair_comparisons(run_id: int = Query(...)):
    """Return all persisted dimension pair comparisons for a run."""
    cache = _load_dim_pair_cache(run_id)
    return {"comparisons": list(cache.values())}


@router.post("/dimension-pair-compare")
def dimension_pair_compare(req: DimensionPairCompareRequest):
    """Compare two entities within a single dimension using LLM.

    Results are persisted to disk. Returns cached result unless force=True.
    """
    from ...llm.gpt_tools import get_client, run_gpt
    from ...llm.gpt_config import (
        azure_api, azure_api_mini, azure_api_nano,
        azure_api_5_mini, azure_api_5_4_mini, azure_api_5,
    )
    from ...db.models import Project
    from datetime import datetime, timezone

    key = _dim_pair_key(req.dimension, req.entity_a, req.entity_b)

    # Check cache
    cache = _load_dim_pair_cache(req.run_id)
    if key in cache and not req.force:
        cached = cache[key]
        cached["cached"] = True
        return cached

    model_map = {
        "gpt-4.1": azure_api, "gpt-4.1-mini": azure_api_mini,
        "gpt-4.1-nano": azure_api_nano, "gpt-5-mini": azure_api_5_mini,
        "gpt-5.4-mini": azure_api_5_4_mini, "gpt-5.1": azure_api_5,
    }
    api_cfg = model_map.get(req.model, azure_api_5_4_mini)
    client = get_client(api_cfg)
    model_name = api_cfg["deployment"]

    session = get_session()
    try:
        project = session.query(Project).get(req.project_id)
        target = (project.target_company or "").strip() if project else ""

        rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=req.run_id, analysis_type="dimension",
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == ""),
            ThreadAnalysisResult.result_json.isnot(None),
        ).all()

        # Check consolidated dims
        from ...db.models import AnalysisRun as _ARPair
        use_consolidated = False
        run_obj = session.query(_ARPair).get(req.run_id)
        if run_obj and getattr(run_obj, "has_consolidated_dims", 0):
            use_consolidated = True

        evidence_a, evidence_b = [], []
        for row in rows:
            try:
                result = _safe_parse_result(row.result_json)
            except Exception:
                continue
            for dim in result.get("dimensions") or []:
                # Resolve dimension name
                if use_consolidated and "consolidated_name" in dim:
                    dim_name = dim["consolidated_name"]
                    if not dim_name:
                        continue
                else:
                    dim_name = dim.get("name", "")
                if dim_name != req.dimension:
                    continue
                url_id = row.source_url.rstrip("/").split("/")[-1] if row.source_url else ""
                ev_text = dim.get("evidence", "")
                for ent, sc, _e in _iter_dimension_entries(dim):
                    if sc == 0 and not dim.get("relevant"):
                        continue
                    snippet = f"[post:{url_id}] (score {sc:+.1f}) {ev_text[:300]}"
                    if ent == req.entity_a:
                        evidence_a.append(snippet)
                    elif ent == req.entity_b:
                        evidence_b.append(snippet)

        custom_prompt = req.prompt.strip() if req.prompt else ""
        default_prompt = (
            f"Compare **{req.entity_a}** vs **{req.entity_b}** on the dimension "
            f"**{req.dimension}**."
        )
        prompt_text = custom_prompt or default_prompt

        system = (
            "You are a senior analyst writing a succinct comparison of two entities "
            "on a specific dimension from social media sentiment data.\n"
            "Rules:\n"
            "- Use markdown formatting with ##/### headers and bullet points\n"
            "- Be concise: 150-250 words total\n"
            "- Start with a one-sentence verdict\n"
            "- Then list 2-4 key differentiators as bullets\n"
            "- Note nuances where one entity is better on some aspects but not others\n"
            "- Cite [post:ID] sparingly — only the most illustrative examples"
            + (f"\nTarget company: {target}" if target else "")
        )
        user = (
            f"{prompt_text}\n\n"
            f"--- Evidence for {req.entity_a} ({len(evidence_a)} excerpts) ---\n"
            + "\n".join(evidence_a[:120]) + "\n\n"
            f"--- Evidence for {req.entity_b} ({len(evidence_b)} excerpts) ---\n"
            + "\n".join(evidence_b[:120])
        )

        answer = run_gpt(client, model_name, [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ], response_type="text", max_tokens=1024)

        if isinstance(answer, dict) and "error" in answer:
            answer = f"Error: {answer.get('error', 'unknown')}"

        result = {
            "key": key,
            "dimension": req.dimension,
            "entity_a": req.entity_a,
            "entity_b": req.entity_b,
            "evidence_count_a": len(evidence_a),
            "evidence_count_b": len(evidence_b),
            "answer": answer,
            "model": req.model,
            "custom_prompt": custom_prompt,
            "created_at": datetime.now(timezone.utc).isoformat(),
            "cached": False,
        }

        # Persist
        cache[key] = result
        _save_dim_pair_cache(req.run_id, cache)

        return result
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        session.close()


# ---------- Insights Analyzer (map / refine) ----------

DEFAULT_INSIGHTS_PROMPT = """Analyze these social media posts and identify:
1. **Intent**: What are users trying to accomplish or express? (e.g., seeking help, complaining, comparing alternatives, praising, asking questions)
2. **Theme**: What recurring themes or topics emerge? (e.g., customer service issues, pricing concerns, product quality, mobile app experience)
3. **Key Claims**: What specific factual claims or assertions are users making? (e.g., "fees are too high", "app crashes frequently", "customer service is unresponsive")

For each category, group similar insights together and track which posts support each insight."""


@router.get("/insights-filters")
def insights_filters(run_id: int = Query(...)):
    """Return available filter options (subreddits, topics, entities) for insights sidebar."""
    session = get_session()
    try:
        # Subreddits
        es_urls = session.query(ThreadAnalysisResult.source_url).filter_by(
            analysis_run_id=run_id, analysis_type="entity_sentiment"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()
        subs = {}
        for (url,) in es_urls:
            s = _extract_subreddit(url)
            if s:
                subs[s] = subs.get(s, 0) + 1

        # Topics
        run = session.query(AnalysisRun).get(run_id)
        use_cons = run.has_consolidated_tags == 1 if run else False
        tt_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="topic_tagging"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()
        topic_counts = defaultdict(int)
        for tr in tt_rows:
            res = _safe_parse_result(tr.result_json)
            if not res: continue
            for it in res.get("items") or []:
                tag = (it.get("consolidated_tag") if use_cons else None) or it.get("tag", "")
                if tag:
                    topic_counts[tag] += 1

        # Entities
        es_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="entity_sentiment"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()
        entity_counts = defaultdict(int)
        for row in es_rows:
            result = _safe_parse_result(row.result_json)
            if not result: continue
            seen = set()
            for it in result.get("items") or []:
                ent = it.get("entity", "")
                if ent and ent not in seen:
                    entity_counts[ent] += 1
                    seen.add(ent)

        return {
            "subreddits": sorted([{"name": s, "count": c} for s, c in subs.items()], key=lambda x: -x["count"]),
            "topics": sorted([{"name": t, "count": c} for t, c in topic_counts.items()], key=lambda x: -x["count"])[:50],
            "entities": sorted([{"name": e, "count": c} for e, c in entity_counts.items()], key=lambda x: -x["count"])[:50],
        }
    finally:
        session.close()


@router.post("/insights-count")
def insights_count(body: dict):
    """Count (and optionally return) the posts matching the given insight filters.

    Body: { run_id, filters: {subreddits[], topics[], entities[], search_term,
            source_level, use_consolidated, date_from, date_to},
            include_posts?: bool (default false), limit?: int (default 200) }
    Returns: { count, posts? [{id, title, snippet, subreddit, source_url, source_created_date}] }
    """
    run_id = body.get("run_id")
    if not run_id:
        raise HTTPException(400, "run_id required")
    filters_cfg = body.get("filters", {})

    sub_list = filters_cfg.get("subreddits", [])
    topic_list = filters_cfg.get("topics", [])
    entity_list = filters_cfg.get("entities", [])
    search_term = (filters_cfg.get("search_term") or "").strip().lower()
    use_consolidated = filters_cfg.get("use_consolidated", False)
    date_from = filters_cfg.get("date_from")
    date_to = filters_cfg.get("date_to")

    include_posts = body.get("include_posts", False)
    limit = min(body.get("limit", 200), 500)

    session = get_session()
    try:
        allowed_urls = _build_post_pool(session, run_id, sub_list, entity_list, topic_list, use_consolidated)
        if not allowed_urls:
            return {"count": 0, "posts": []}

        # Build thread info from TAR (most threads don't have RawPost entries)
        # Get date info from TAR source_created_date
        tar_date_rows = session.query(
            ThreadAnalysisResult.source_url,
            ThreadAnalysisResult.source_created_date,
        ).filter_by(analysis_run_id=run_id).filter(
            ThreadAnalysisResult.source_url.in_(list(allowed_urls)),
        ).distinct(ThreadAnalysisResult.source_url).all()

        # Build url -> date lookup
        url_dates = {}
        for url, dt in tar_date_rows:
            if url not in url_dates and dt:
                url_dates[url] = str(dt)[:10]

        # Apply date filters on TAR URLs
        filtered_urls = set(allowed_urls)
        if date_from:
            filtered_urls = {u for u in filtered_urls if url_dates.get(u, "") >= date_from}
        if date_to:
            filtered_urls = {u for u in filtered_urls if url_dates.get(u, "") <= date_to}

        # Try to match with RawPost for title/snippet enrichment
        normalized_map = {}  # normalized -> original TAR url
        for u in filtered_urls:
            normalized_map[_normalize_reddit_url(u)] = u

        raw_posts = session.query(RawPost).all()
        raw_lookup = {}  # TAR url -> RawPost
        for p in raw_posts:
            norm = _normalize_reddit_url(p.source_url)
            if norm in normalized_map:
                raw_lookup[normalized_map[norm]] = p

        # Apply search_term filter (search in RawPost title/snippet if available,
        # or in entity_sentiment contexts)
        if search_term:
            if raw_lookup:
                # Search in RawPost data where available
                matched = set()
                for url in filtered_urls:
                    rp = raw_lookup.get(url)
                    if rp and (search_term in (rp.title or "").lower() or search_term in (rp.snippet or "").lower()):
                        matched.add(url)
                filtered_urls = matched
            else:
                # Search in entity_sentiment contexts from TAR
                es_rows = session.query(ThreadAnalysisResult).filter_by(
                    analysis_run_id=run_id, analysis_type="entity_sentiment",
                ).filter(
                    ThreadAnalysisResult.source_url.in_(list(filtered_urls)),
                ).all()
                matched = set()
                for row in es_rows:
                    result = _safe_parse_result(row.result_json)
                    if not result:
                        continue
                    for it in result.get("items") or []:
                        if search_term in (it.get("context") or "").lower():
                            matched.add(row.source_url)
                            break
                filtered_urls = matched

        result = {"count": len(filtered_urls)}
        if include_posts:
            posts_out = []
            for url in list(filtered_urls)[:limit]:
                rp = raw_lookup.get(url)
                posts_out.append({
                    "id": rp.id if rp else 0,
                    "title": rp.title if rp else url.rstrip("/").split("/")[-1].replace("_", " "),
                    "snippet": (rp.snippet or "")[:500] if rp else "",
                    "source_url": url,
                    "subreddit": (rp.subreddit if rp else None) or _extract_subreddit(url),
                    "source_created_date": (str(rp.source_created_date) if rp and rp.source_created_date else None) or url_dates.get(url, ""),
                    "score": rp.score if rp else None,
                    "num_comments": rp.num_comments if rp else None,
                })
            result["posts"] = posts_out
        return result
    finally:
        session.close()


@router.post("/insights-analyze")
def insights_analyze(body: dict):
    """Run a map/refine insights analysis on posts matching the given filters.

    Body: { run_id, prompt?, filters: {subreddits[], topics[], entities[], search_term, source_level,
            use_consolidated, date_from, date_to}, model? }
    """
    from ...llm.gpt_tools import get_client, run_gpt, parse_json_string
    from ...api.routes.jobs import _get_model_map
    from ...db.models import InsightsRun as IR

    run_id = body.get("run_id")
    user_prompt = (body.get("prompt") or DEFAULT_INSIGHTS_PROMPT).strip()
    filters_cfg = body.get("filters", {})
    model_name = body.get("model", "gpt-5.4-mini")

    if not run_id:
        raise HTTPException(400, "run_id required")

    sub_list = filters_cfg.get("subreddits", [])
    topic_list = filters_cfg.get("topics", [])
    entity_list = filters_cfg.get("entities", [])
    search_term = (filters_cfg.get("search_term") or "").strip().lower()
    use_consolidated = filters_cfg.get("use_consolidated", False)
    date_from = filters_cfg.get("date_from")
    date_to = filters_cfg.get("date_to")

    session = get_session()
    try:
        # ----- Gather post pool from TAR -----
        allowed_urls = _build_post_pool(session, run_id, sub_list, entity_list, topic_list, use_consolidated)

        # Apply date filters using TAR source_created_date
        if date_from or date_to:
            tar_date_rows = session.query(
                ThreadAnalysisResult.source_url,
                ThreadAnalysisResult.source_created_date,
            ).filter_by(analysis_run_id=run_id).filter(
                ThreadAnalysisResult.source_url.in_(list(allowed_urls)),
            ).distinct(ThreadAnalysisResult.source_url).all()
            url_dates = {}
            for url, dt in tar_date_rows:
                if url not in url_dates and dt:
                    url_dates[url] = str(dt)[:10]
            if date_from:
                allowed_urls = {u for u in allowed_urls if url_dates.get(u, "") >= date_from}
            if date_to:
                allowed_urls = {u for u in allowed_urls if url_dates.get(u, "") <= date_to}

        # Try RawPost enrichment via normalized URL matching
        normalized_map = {}
        for u in allowed_urls:
            normalized_map[_normalize_reddit_url(u)] = u
        raw_posts_all = session.query(RawPost).all()
        raw_lookup = {}
        for p in raw_posts_all:
            norm = _normalize_reddit_url(p.source_url)
            if norm in normalized_map:
                raw_lookup[normalized_map[norm]] = p

        # Apply search filter
        if search_term:
            if raw_lookup:
                matched = set()
                for url in allowed_urls:
                    rp = raw_lookup.get(url)
                    if rp and (search_term in (rp.title or "").lower() or search_term in (rp.snippet or "").lower()):
                        matched.add(url)
                allowed_urls = matched
            else:
                es_rows = session.query(ThreadAnalysisResult).filter_by(
                    analysis_run_id=run_id, analysis_type="entity_sentiment",
                ).filter(ThreadAnalysisResult.source_url.in_(list(allowed_urls))).all()
                matched = set()
                for row in es_rows:
                    result = _safe_parse_result(row.result_json)
                    if not result: continue
                    for it in result.get("items") or []:
                        if search_term in (it.get("context") or "").lower():
                            matched.add(row.source_url)
                            break
                allowed_urls = matched

        if not allowed_urls:
            raise HTTPException(400, "No posts match the selected filters")

        # ----- Step 1: Schema Detection -----
        model_map = _get_model_map()
        api_cfg = model_map.get(model_name, model_map.get("gpt-5.4-mini"))
        client = get_client(api_cfg)
        deployment = api_cfg["deployment"]

        schema_raw = run_gpt(client, deployment, [
            {"role": "system", "content": "You extract analysis category names from user prompts. Return only a JSON array of short snake_case keys."},
            {"role": "user", "content": (
                f"A user wants to analyze social media posts with this prompt:\n\n"
                f"\"\"\"\n{user_prompt}\n\"\"\"\n\n"
                "Extract the category names/keys that the user expects as output. "
                "Return a JSON array of short snake_case key names. Example:\n"
                "[\"intent\", \"theme\", \"key_claims\"]\n"
                "Return ONLY the JSON array, nothing else."
            )},
        ], response_type="json", max_tokens=256)

        def _extract_schema_categories(value):
            if isinstance(value, list):
                return [str(v).strip() for v in value if str(v).strip()]
            if isinstance(value, dict):
                for key in ("categories", "keys", "schema", "items"):
                    rows = value.get(key)
                    if isinstance(rows, list):
                        return [str(v).strip() for v in rows if str(v).strip()]
            return []

        try:
            parsed_schema = parse_json_string(schema_raw, client, deployment) if isinstance(schema_raw, str) else schema_raw
            categories = _extract_schema_categories(parsed_schema)
            if not categories:
                categories = ["intent", "theme", "key_claims"]
        except Exception:
            categories = ["intent", "theme", "key_claims"]

        # ----- Step 2: Map Phase -----
        BATCH_SIZE = 500

        # Build post text blocks from RawPost where available, else from TAR contexts
        urls_list = list(allowed_urls)
        urls_needing_context = [u for u in urls_list if u not in raw_lookup]
        tar_contexts = {}
        if urls_needing_context:
            es_rows = session.query(ThreadAnalysisResult).filter_by(
                analysis_run_id=run_id, analysis_type="entity_sentiment",
            ).filter(ThreadAnalysisResult.source_url.in_(urls_needing_context)).all()
            for row in es_rows:
                if row.source_url in tar_contexts:
                    continue
                result = _safe_parse_result(row.result_json)
                if not result: continue
                contexts = []
                for it in result.get("items") or []:
                    ctx = (it.get("context") or "").strip()
                    if ctx and len(contexts) < 5:
                        ent = it.get("entity", "")
                        sc = it.get("score", "")
                        contexts.append(f"({ent} {sc:+.1f}) {ctx[:200]}" if isinstance(sc, (int, float)) else ctx[:200])
                if contexts:
                    tar_contexts[row.source_url] = " | ".join(contexts)

        post_texts = []
        for idx, url in enumerate(urls_list):
            rp = raw_lookup.get(url)
            if rp:
                text = f"[ID:{rp.id}]"
                if rp.subreddit:
                    text += f" r/{rp.subreddit}"
                if rp.title:
                    text += f" | {rp.title[:150]}"
                if rp.snippet:
                    text += f" | {rp.snippet[:300]}"
            else:
                slug = url.rstrip("/").split("/")[-1].replace("_", " ")
                sub = _extract_subreddit(url)
                text = f"[ID:{idx + 100000}]"
                if sub:
                    text += f" r/{sub}"
                text += f" | {slug[:150]}"
                ctx = tar_contexts.get(url, "")
                if ctx:
                    text += f" | {ctx[:400]}"
            post_texts.append(text)

        cat_desc = ", ".join(f'"{c}"' for c in categories)
        batches = [post_texts[i:i + BATCH_SIZE] for i in range(0, len(post_texts), BATCH_SIZE)]

        batch_results = []
        for batch in batches:
            posts_block = "\n".join(batch)
            map_prompt = (
                f"Analyze these {len(batch)} social media posts according to the following instructions:\n\n"
                f"\"\"\"\n{user_prompt}\n\"\"\"\n\n"
                f"Return a JSON object with these keys: {cat_desc}\n"
                "Each key's value must be an array of insight objects:\n"
                "{\"insight\": \"short description of the insight\", \"posts\": [list of post IDs as integers]}\n\n"
                "Rules:\n"
                "- Each insight should be a concise, specific finding\n"
                "- Group similar observations into the same insight\n"
                "- Only include post IDs that actually support the insight\n"
                "- Post IDs are the numbers after [ID:...] in the data\n"
                "- Aim for 5-20 insights per category depending on the data\n\n"
                f"POSTS:\n{posts_block}\n\n"
                "Return ONLY valid JSON."
            )

            raw = run_gpt(client, deployment, [
                {"role": "system", "content": (
                    "You are an expert qualitative analyst. Analyze social media posts and return structured insights. "
                    "Return only valid JSON matching the requested schema."
                )},
                {"role": "user", "content": map_prompt},
            ], response_type="json", max_tokens=8000)

            parsed = parse_json_string(raw, client, deployment) if raw else {}
            if parsed:
                batch_results.append(parsed)

        if not batch_results:
            raise HTTPException(500, "LLM analysis failed to produce results")

        # ----- Step 3: Refine Phase -----
        if len(batch_results) == 1:
            final_result = batch_results[0]
        else:
            merged = {}
            for br in batch_results:
                for cat in categories:
                    if cat not in merged:
                        merged[cat] = []
                    items = br.get(cat, [])
                    if isinstance(items, list):
                        merged[cat].extend(items)

            refine_raw = run_gpt(client, deployment, [
                {"role": "system", "content": "You merge and deduplicate qualitative analysis results. Return only valid JSON."},
                {"role": "user", "content": (
                    f"Below are raw analysis results from {len(batch_results)} batches of social media posts. "
                    f"Merge duplicate or highly-similar insights within each category.\n\n"
                    f"Categories: {cat_desc}\n\n"
                    f"When merging, combine the post ID lists. Keep the best wording for each insight.\n\n"
                    f"RAW RESULTS:\n{json_module.dumps(merged)}\n\n"
                    "Return the merged JSON with the same structure. Return ONLY valid JSON."
                )},
            ], response_type="json", max_tokens=8000)
            final_result = parse_json_string(refine_raw, client, deployment) if refine_raw else merged

        for cat in categories:
            if cat not in final_result:
                final_result[cat] = []

        # ----- Step 4: Store -----
        filters_data = {
            "subreddits": sub_list,
            "topics": topic_list,
            "entities": entity_list,
            "search_term": search_term if search_term else "",
            "source_level": filters_cfg.get("source_level", "all"),
            "use_consolidated": use_consolidated,
            "date_from": date_from,
            "date_to": date_to,
        }

        ir = IR(
            analysis_run_id=run_id,
            prompt=user_prompt,
            filters_json=json_module.dumps(filters_data),
            schema_json=json_module.dumps(categories),
            result_json=json_module.dumps(final_result),
            post_count=len(urls_list),
            model_used=model_name,
            status="done",
        )
        session.add(ir)
        session.commit()

        return {
            "id": ir.id,
            "categories": categories,
            "result": final_result,
            "post_count": len(urls_list),
            "created_at": str(ir.created_at),
        }
    except HTTPException:
        raise
    except Exception as e:
        session.rollback()
        raise HTTPException(500, f"Insights analysis failed: {str(e)}")
    finally:
        session.close()


@router.get("/insights-runs")
def list_insights_runs(run_id: int = Query(...)):
    """List all past insight analysis runs for a given analysis run."""
    from ...db.models import InsightsRun as IR

    session = get_session()
    try:
        rows = session.query(IR).filter_by(analysis_run_id=run_id).order_by(IR.created_at.desc()).all()
        return [{
            "id": r.id,
            "prompt": r.prompt[:120] + ("..." if len(r.prompt) > 120 else ""),
            "filters": json_module.loads(r.filters_json) if r.filters_json else {},
            "categories": json_module.loads(r.schema_json) if r.schema_json else [],
            "post_count": r.post_count,
            "model_used": r.model_used,
            "status": r.status,
            "created_at": str(r.created_at),
        } for r in rows]
    finally:
        session.close()


@router.get("/insights-run-detail/{insights_run_id}")
def insights_run_detail(insights_run_id: int):
    """Get the full result of a specific insights run."""
    from ...db.models import InsightsRun as IR

    session = get_session()
    try:
        ir = session.query(IR).get(insights_run_id)
        if not ir:
            raise HTTPException(404, "Insights run not found")
        return {
            "id": ir.id,
            "prompt": ir.prompt,
            "filters": json_module.loads(ir.filters_json) if ir.filters_json else {},
            "categories": json_module.loads(ir.schema_json) if ir.schema_json else [],
            "result": _safe_parse_result(ir.result_json),
            "post_count": ir.post_count,
            "model_used": ir.model_used,
            "status": ir.status,
            "error": ir.error,
            "created_at": str(ir.created_at),
        }
    finally:
        session.close()


@router.get("/insights-posts")
def insights_posts(post_ids: str = Query(..., description="Comma-separated post IDs")):
    """Get post details for given IDs (for viewing posts from insight results)."""
    ids = [int(i.strip()) for i in post_ids.split(",") if i.strip().isdigit()]
    if not ids:
        return []

    session = get_session()
    try:
        posts = session.query(RawPost).filter(RawPost.id.in_(ids)).all()
        return [{
            "id": p.id,
            "title": p.title,
            "snippet": p.snippet[:500] if p.snippet else "",
            "source_url": p.source_url,
            "subreddit": p.subreddit or _extract_subreddit(p.source_url),
            "author": p.author,
            "score": p.score,
            "num_comments": p.num_comments,
            "source_created_date": str(p.source_created_date) if p.source_created_date else "",
        } for p in posts]
    finally:
        session.close()


# ---------- Period / Entity Comparison ----------

DEFAULT_COMPARISON_PROMPT = """Compare these two sets of social media posts and identify:
1. **Shifts in sentiment**: How has overall sentiment changed? What specific topics became more positive or negative?
2. **Emerging themes**: What new themes or concerns appeared in Period B that were not present in Period A?
3. **Declining themes**: What topics from Period A have diminished or disappeared?
4. **Key changes**: What are the most significant differences between the two periods?

Provide a structured comparison with specific examples and post references."""


def _build_post_pool(session, run_id, sub_list, entity_list, topic_list, use_consolidated):
    """Build the set of allowed source URLs after applying sub/entity/topic filters.
    Returns (allowed_urls, all_tar_urls)."""
    all_tar_urls = {
        r[0] for r in session.query(ThreadAnalysisResult.source_url).filter_by(
            analysis_run_id=run_id
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).distinct().all()
    }
    allowed_urls = set(all_tar_urls)

    if sub_list:
        sub_set = {s.lower() for s in sub_list}
        allowed_urls = {u for u in allowed_urls if _extract_subreddit(u).lower() in sub_set}

    if entity_list:
        entity_set = {e.lower() for e in entity_list}
        es_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="entity_sentiment"
        ).filter(
            ThreadAnalysisResult.source_url.in_(list(allowed_urls)),
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()
        urls_with_entity = set()
        for row in es_rows:
            result = _safe_parse_result(row.result_json)
            if not result: continue
            for it in result.get("items") or []:
                if it.get("entity", "").lower() in entity_set:
                    urls_with_entity.add(row.source_url)
                    break
        allowed_urls &= urls_with_entity

    if topic_list:
        topic_set = {t.lower() for t in topic_list}
        tt_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="topic_tagging"
        ).filter(
            ThreadAnalysisResult.source_url.in_(list(allowed_urls)),
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()
        urls_with_topic = set()
        for tr in tt_rows:
            res = _safe_parse_result(tr.result_json)
            if not res: continue
            for it in res.get("items") or []:
                tag = (it.get("consolidated_tag") if use_consolidated else None) or it.get("tag", "")
                if tag.lower() in topic_set:
                    urls_with_topic.add(tr.source_url)
                    break
        allowed_urls &= urls_with_topic

    return allowed_urls


def _posts_to_block(posts, limit=500):
    """Format posts as a compact text block with IDs."""
    lines = []
    for p in posts[:limit]:
        line = f"[ID:{p.id}]"
        if p.subreddit:
            line += f" r/{p.subreddit}"
        date_str = str(p.source_created_date)[:10] if p.source_created_date else ""
        if date_str:
            line += f" ({date_str})"
        if p.title:
            line += f" | {p.title[:150]}"
        if p.snippet:
            line += f" | {p.snippet[:250]}"
        lines.append(line)
    return lines


@router.get("/comparison-volume")
def comparison_volume(
    run_id: int = Query(...),
    x_axis: str = Query("tag", description="tag|keyword|phrase"),
    subreddits: str = Query(""),
    entities: str = Query(""),
    use_consolidated: bool = Query(False),
):
    """Post volume by tag/keyword/phrase with subreddit/entity filters."""
    session = get_session()
    try:
        sub_list = [s.strip() for s in subreddits.split(",") if s.strip()] if subreddits else []
        entity_list = [e.strip() for e in entities.split(",") if e.strip()] if entities else []

        allowed_urls = _build_post_pool(session, run_id, sub_list, entity_list, [], use_consolidated)
        if not allowed_urls:
            return {"items": [], "subreddits": [], "entities": []}

        if x_axis == "tag":
            # Count posts per topic tag
            tt_rows = session.query(ThreadAnalysisResult).filter_by(
                analysis_run_id=run_id, analysis_type="topic_tagging"
            ).filter(
                ThreadAnalysisResult.source_url.in_(list(allowed_urls)),
                (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
            ).all()
            tag_counts = defaultdict(int)
            for tr in tt_rows:
                res = _safe_parse_result(tr.result_json)
                if not res: continue
                for it in res.get("items") or []:
                    tag = (it.get("consolidated_tag") if use_consolidated else None) or it.get("tag", "")
                    if tag:
                        tag_counts[tag] += 1
            items = sorted([{"name": t, "count": c} for t, c in tag_counts.items()], key=lambda x: -x["count"])

        elif x_axis == "keyword":
            # Count keywords from RawPosts
            posts = session.query(RawPost).filter(RawPost.source_url.in_(list(allowed_urls))).all()
            word_counts = defaultdict(int)
            import re
            for p in posts:
                text = ((p.title or "") + " " + (p.snippet or "")).lower()
                words = re.findall(r'\b[a-z]{3,}\b', text)
                seen = set()
                for w in words:
                    if w not in seen:
                        word_counts[w] += 1
                        seen.add(w)
            # Filter stopwords
            stop = {"the", "and", "for", "are", "was", "were", "but", "not", "you", "all", "any",
                    "can", "had", "her", "his", "how", "its", "may", "new", "now", "old", "see",
                    "way", "who", "did", "get", "has", "him", "let", "say", "she", "too", "use",
                    "that", "this", "with", "have", "from", "they", "been", "just", "like", "will",
                    "than", "them", "then", "what", "when", "your", "about", "would", "there",
                    "their", "which", "could", "other", "into", "more", "some", "time", "very",
                    "make", "much", "also", "know", "back", "only", "come", "made", "over", "such",
                    "really", "dont", "even", "still", "after", "think", "being", "those", "going",
                    "https", "http", "www", "com", "org"}
            items = sorted(
                [{"name": w, "count": c} for w, c in word_counts.items() if w not in stop],
                key=lambda x: -x["count"]
            )[:80]

        else:  # phrase
            posts = session.query(RawPost).filter(RawPost.source_url.in_(list(allowed_urls))).all()
            phrase_counts = defaultdict(int)
            import re
            for p in posts:
                text = ((p.title or "") + " " + (p.snippet or "")).lower()
                words = re.findall(r'\b[a-z]{3,}\b', text)
                seen = set()
                for i in range(len(words) - 1):
                    bigram = f"{words[i]} {words[i+1]}"
                    if bigram not in seen:
                        phrase_counts[bigram] += 1
                        seen.add(bigram)
            stop = {"the", "and", "for", "are", "was", "this", "that", "with", "have", "from",
                    "they", "been", "just", "like", "will", "than", "them", "then", "what",
                    "https", "http", "www", "com", "dont"}
            items = sorted(
                [{"name": p, "count": c} for p, c in phrase_counts.items()
                 if not any(w in stop for w in p.split())],
                key=lambda x: -x["count"]
            )[:80]

        # Also return available filters
        all_es = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="entity_sentiment"
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()
        sub_counts = {}
        ent_counts = defaultdict(int)
        for row in all_es:
            s = _extract_subreddit(row.source_url)
            if s:
                sub_counts[s] = sub_counts.get(s, 0) + 1
            result = _safe_parse_result(row.result_json)
            if not result: continue
            seen = set()
            for it in result.get("items") or []:
                ent = it.get("entity", "")
                if ent and ent not in seen:
                    ent_counts[ent] += 1
                    seen.add(ent)

        return {
            "items": items[:60],
            "subreddits": sorted([{"name": s, "count": c} for s, c in sub_counts.items()], key=lambda x: -x["count"]),
            "entities": sorted([{"name": e, "count": c} for e, c in ent_counts.items()], key=lambda x: -x["count"])[:50],
        }
    finally:
        session.close()


@router.post("/comparison-analyze")
def comparison_analyze(body: dict):
    """Run an LLM comparison between two time periods or two entities.

    Body: { run_id, comparison_type: "period"|"entity",
            prompt?,
            filters: { subreddits[], topics[], entities[], use_consolidated },
            period_a: {from, to}, period_b: {from, to},
            entity_a?, entity_b?,  // for entity comparison
            model? }
    """
    from ...llm.gpt_tools import get_client, run_gpt, parse_json_string
    from ...api.routes.jobs import _get_model_map
    from ...db.models import ComparisonRun as CR

    run_id = body.get("run_id")
    comp_type = body.get("comparison_type", "period")
    user_prompt = (body.get("prompt") or DEFAULT_COMPARISON_PROMPT).strip()
    filters_cfg = body.get("filters", {})
    model_name = body.get("model", "gpt-5.4-mini")

    if not run_id:
        raise HTTPException(400, "run_id required")

    sub_list = filters_cfg.get("subreddits", [])
    topic_list = filters_cfg.get("topics", [])
    entity_filter = filters_cfg.get("entities", [])
    use_consolidated = filters_cfg.get("use_consolidated", False)

    session = get_session()
    try:
        allowed_urls = _build_post_pool(session, run_id, sub_list, entity_filter, topic_list, use_consolidated)
        if not allowed_urls:
            raise HTTPException(400, "No posts match the selected filters")

        all_posts = session.query(RawPost).filter(RawPost.source_url.in_(list(allowed_urls))).all()

        model_map = _get_model_map()
        api_cfg = model_map.get(model_name, model_map.get("gpt-5.4-mini"))
        client = get_client(api_cfg)
        deployment = api_cfg["deployment"]

        filters_data = {
            "subreddits": sub_list,
            "topics": topic_list,
            "entities": entity_filter,
            "use_consolidated": use_consolidated,
            "comparison_type": comp_type,
        }

        if comp_type == "entity":
            # Compare two entities (or entity list by entity)
            entity_a = body.get("entity_a", "")
            entity_b = body.get("entity_b", "")
            if not entity_a or not entity_b:
                raise HTTPException(400, "entity_a and entity_b required for entity comparison")

            filters_data["entity_a"] = entity_a
            filters_data["entity_b"] = entity_b

            # Gather entity evidence from entity_sentiment
            es_rows = session.query(ThreadAnalysisResult).filter_by(
                analysis_run_id=run_id, analysis_type="entity_sentiment"
            ).filter(
                ThreadAnalysisResult.source_url.in_(list(allowed_urls)),
                (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
            ).all()

            ev_a, ev_b = [], []
            urls_a, urls_b = set(), set()
            for row in es_rows:
                result = _safe_parse_result(row.result_json)
                if not result: continue
                url_id = row.source_url.rstrip("/").split("/")[-1] if row.source_url else ""
                sub = _extract_subreddit(row.source_url)
                for it in result.get("items") or []:
                    ent = it.get("entity", "")
                    ctx = it.get("context", "")
                    score = it.get("score", 0)
                    if ent.lower() == entity_a.lower() and ctx:
                        ev_a.append(f"[post:{url_id}] [{score:+.2f}] {ctx[:200]}")
                        urls_a.add(row.source_url)
                    elif ent.lower() == entity_b.lower() and ctx:
                        ev_b.append(f"[post:{url_id}] [{score:+.2f}] {ctx[:200]}")
                        urls_b.add(row.source_url)

            if not ev_a and not ev_b:
                raise HTTPException(400, "No evidence found for the selected entities")

            compare_prompt = (
                f"Compare sentiment and perception of two entities based on social media data:\n\n"
                f"USER INSTRUCTIONS:\n\"\"\"\n{user_prompt}\n\"\"\"\n\n"
                f"=== Entity A: {entity_a} ({len(ev_a)} mentions) ===\n"
                + "\n".join(ev_a[:200]) + "\n\n"
                f"=== Entity B: {entity_b} ({len(ev_b)} mentions) ===\n"
                + "\n".join(ev_b[:200]) + "\n\n"
                "Provide a structured comparison. Use [post:ID] references. Return a JSON with keys:\n"
                '{"summary": "overall comparison", "entity_a_profile": "...", "entity_b_profile": "...", '
                '"key_differences": ["..."], "shared_themes": ["..."]}'
            )

            raw = run_gpt(client, deployment, [
                {"role": "system", "content": "You are an expert analyst comparing perceptions of two entities in social media. Return valid JSON."},
                {"role": "user", "content": compare_prompt},
            ], response_type="json", max_tokens=8000)
            final_result = parse_json_string(raw, client, deployment) if raw else {}

            cr = CR(
                analysis_run_id=run_id,
                comparison_type="entity",
                prompt=user_prompt,
                filters_json=json_module.dumps(filters_data),
                result_json=json_module.dumps(final_result),
                post_count_a=len(urls_a),
                post_count_b=len(urls_b),
                model_used=model_name,
                status="done",
            )
            session.add(cr)
            session.commit()

            return {
                "id": cr.id,
                "comparison_type": "entity",
                "result": final_result,
                "post_count_a": len(urls_a),
                "post_count_b": len(urls_b),
                "created_at": str(cr.created_at),
            }

        else:
            # Period comparison
            period_a = body.get("period_a", {})
            period_b = body.get("period_b", {})
            if not period_a.get("from") or not period_a.get("to"):
                raise HTTPException(400, "period_a with from/to required")
            if not period_b.get("from") or not period_b.get("to"):
                raise HTTPException(400, "period_b with from/to required")

            filters_data["period_a"] = period_a
            filters_data["period_b"] = period_b

            posts_a = [p for p in all_posts
                       if p.source_created_date
                       and str(p.source_created_date)[:10] >= period_a["from"]
                       and str(p.source_created_date)[:10] <= period_a["to"]]
            posts_b = [p for p in all_posts
                       if p.source_created_date
                       and str(p.source_created_date)[:10] >= period_b["from"]
                       and str(p.source_created_date)[:10] <= period_b["to"]]

            if not posts_a and not posts_b:
                raise HTTPException(400, "No posts found in either period")

            # Also gather entity context for selected entities if present
            entity_context = ""
            if entity_filter:
                es_rows = session.query(ThreadAnalysisResult).filter_by(
                    analysis_run_id=run_id, analysis_type="entity_sentiment"
                ).filter(
                    ThreadAnalysisResult.source_url.in_(list(allowed_urls)),
                    (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
                ).all()

                urls_a_set = {p.source_url for p in posts_a}
                urls_b_set = {p.source_url for p in posts_b}
                ent_set = {e.lower() for e in entity_filter}

                ent_ev_a, ent_ev_b = [], []
                for row in es_rows:
                    result = _safe_parse_result(row.result_json)
                    if not result: continue
                    for it in result.get("items") or []:
                        ent = it.get("entity", "")
                        if ent.lower() not in ent_set:
                            continue
                        ctx = it.get("context", "")
                        score = it.get("score", 0)
                        if row.source_url in urls_a_set and ctx:
                            ent_ev_a.append(f"[{ent}] [{score:+.2f}] {ctx[:150]}")
                        elif row.source_url in urls_b_set and ctx:
                            ent_ev_b.append(f"[{ent}] [{score:+.2f}] {ctx[:150]}")

                if ent_ev_a or ent_ev_b:
                    entity_context = (
                        f"\n\n=== Entity-level evidence (entities: {', '.join(entity_filter)}) ===\n"
                        f"Period A ({len(ent_ev_a)} mentions):\n" + "\n".join(ent_ev_a[:100]) + "\n\n"
                        f"Period B ({len(ent_ev_b)} mentions):\n" + "\n".join(ent_ev_b[:100])
                    )

            block_a = _posts_to_block(posts_a, 400)
            block_b = _posts_to_block(posts_b, 400)

            compare_prompt = (
                f"Compare these two periods of social media data:\n\n"
                f"USER INSTRUCTIONS:\n\"\"\"\n{user_prompt}\n\"\"\"\n\n"
                f"=== Period A: {period_a['from']} to {period_a['to']} ({len(posts_a)} posts) ===\n"
                + "\n".join(block_a) + "\n\n"
                f"=== Period B: {period_b['from']} to {period_b['to']} ({len(posts_b)} posts) ===\n"
                + "\n".join(block_b)
                + entity_context + "\n\n"
                "Provide a structured comparison. Reference specific post IDs using [ID:xxx]. "
                "Return a JSON with keys:\n"
                '{"summary": "overall comparison", "period_a_profile": "...", "period_b_profile": "...", '
                '"key_changes": ["..."], "emerging_themes": ["..."], "declining_themes": ["..."]}'
            )

            raw = run_gpt(client, deployment, [
                {"role": "system", "content": (
                    "You are an expert analyst comparing two time periods of social media data. "
                    "Be specific, cite post IDs, and return valid JSON."
                )},
                {"role": "user", "content": compare_prompt},
            ], response_type="json", max_tokens=8000)
            final_result = parse_json_string(raw, client, deployment) if raw else {}

            cr = CR(
                analysis_run_id=run_id,
                comparison_type="period",
                prompt=user_prompt,
                filters_json=json_module.dumps(filters_data),
                result_json=json_module.dumps(final_result),
                post_count_a=len(posts_a),
                post_count_b=len(posts_b),
                model_used=model_name,
                status="done",
            )
            session.add(cr)
            session.commit()

            return {
                "id": cr.id,
                "comparison_type": "period",
                "result": final_result,
                "post_count_a": len(posts_a),
                "post_count_b": len(posts_b),
                "created_at": str(cr.created_at),
            }

    except HTTPException:
        raise
    except Exception as e:
        session.rollback()
        raise HTTPException(500, f"Comparison failed: {str(e)}")
    finally:
        session.close()


@router.get("/comparison-runs")
def list_comparison_runs(run_id: int = Query(...)):
    """List all past comparison runs for a given analysis run."""
    from ...db.models import ComparisonRun as CR

    session = get_session()
    try:
        rows = session.query(CR).filter_by(analysis_run_id=run_id).order_by(CR.created_at.desc()).all()
        return [{
            "id": r.id,
            "comparison_type": r.comparison_type,
            "prompt": r.prompt[:120] + ("..." if len(r.prompt) > 120 else ""),
            "filters": json_module.loads(r.filters_json) if r.filters_json else {},
            "post_count_a": r.post_count_a,
            "post_count_b": r.post_count_b,
            "model_used": r.model_used,
            "status": r.status,
            "created_at": str(r.created_at),
        } for r in rows]
    finally:
        session.close()


@router.get("/comparison-run-detail/{comparison_run_id}")
def comparison_run_detail(comparison_run_id: int):
    """Get the full result of a specific comparison run."""
    from ...db.models import ComparisonRun as CR

    session = get_session()
    try:
        cr = session.query(CR).get(comparison_run_id)
        if not cr:
            raise HTTPException(404, "Comparison run not found")
        return {
            "id": cr.id,
            "comparison_type": cr.comparison_type,
            "prompt": cr.prompt,
            "filters": json_module.loads(cr.filters_json) if cr.filters_json else {},
            "result": _safe_parse_result(cr.result_json),
            "post_count_a": cr.post_count_a,
            "post_count_b": cr.post_count_b,
            "model_used": cr.model_used,
            "status": cr.status,
            "error": cr.error,
            "created_at": str(cr.created_at),
        }
    finally:
        session.close()


# ---------- Pipeline Data Overview ----------

def _classic_pipeline_overview(session, run_id: int):
    """Fallback overview for runs produced by the classic PostAnalysis pipeline."""
    run = session.query(AnalysisRun).get(run_id)
    if not run:
        return None

    analyses = (
        session.query(PostAnalysis)
        .filter(
            PostAnalysis.analysis_run_id == run_id,
            PostAnalysis.project_id == run.project_id,
        )
        .all()
    )
    if not analyses:
        return None

    post_ids = sorted({pa.raw_post_id for pa in analyses if pa.raw_post_id})
    posts = session.query(RawPost).filter(RawPost.id.in_(post_ids)).all() if post_ids else []

    thread_keys = {(p.source_url or str(p.id)) for p in posts}
    sub_counts = defaultdict(int)
    daily = defaultdict(int)
    dates = []
    total_comments = 0
    for p in posts:
        if p.subreddit:
            sub_counts[p.subreddit] += 1
        if p.source_created_date:
            day = str(p.source_created_date)[:10]
            dates.append(day)
            daily[day] += 1
        total_comments += int(p.num_comments or 0)

    sent_counts = defaultdict(int)
    for pa in analyses:
        label = (pa.sentiment_label or "neutral").strip().lower() or "neutral"
        sent_counts[label] += 1

    entity_data = defaultdict(lambda: {"count": 0, "pos": 0, "neg": 0, "neu": 0})
    ent_rows = (
        session.query(PostEntity)
        .filter(
            PostEntity.analysis_run_id == run_id,
            PostEntity.project_id == run.project_id,
        )
        .all()
    )
    for ent in ent_rows:
        name = (ent.canonical_name or ent.entity_name or "").strip()
        if not name:
            continue
        entity_data[name]["count"] += 1
        label = (ent.sentiment_toward or "neutral").strip().lower()
        if label == "positive":
            entity_data[name]["pos"] += 1
        elif label == "negative":
            entity_data[name]["neg"] += 1
        else:
            entity_data[name]["neu"] += 1

    topic_rows = (
        session.query(Topic.name, func.count(PostTopic.id))
        .join(PostTopic, PostTopic.topic_id == Topic.id)
        .filter(
            Topic.project_id == run.project_id,
            PostTopic.analysis_run_id == run_id,
        )
        .group_by(Topic.name)
        .all()
    )

    return {
        "total_threads": len(thread_keys),
        "total_posts": len(analyses),
        "total_comments": total_comments,
        "date_range": {"min": min(dates) if dates else None, "max": max(dates) if dates else None},
        "subreddits": sorted(
            [{"name": s, "count": c} for s, c in sub_counts.items()],
            key=lambda x: -x["count"],
        ),
        "entities": sorted(
            [
                {
                    "name": name,
                    "count": data["count"],
                    "positive": data["pos"],
                    "negative": data["neg"],
                    "neutral": data["neu"],
                }
                for name, data in entity_data.items()
            ],
            key=lambda x: -x["count"],
        )[:50],
        "tags": sorted(
            [{"name": name, "count": count} for name, count in topic_rows if name],
            key=lambda x: -x["count"],
        )[:50],
        "sentiment_dist": [{"label": label, "count": count} for label, count in sent_counts.items()],
        "daily_volume": sorted(
            [{"date": day, "count": count} for day, count in daily.items()],
            key=lambda x: x["date"],
        ),
        "has_consolidated_tags": False,
        "source": "classic",
    }


@router.get("/pipeline-overview")
def pipeline_overview(run_id: int = Query(...)):
    """Comprehensive macro-level overview of pipeline data for an analysis run.

    Returns: thread/post/comment counts, subreddit breakdown, entity breakdown,
    tag breakdown, date range, sentiment distribution, and daily volume.
    """
    session = get_session()
    try:
        # Classic analysis runs store the same concepts in PostAnalysis/PostEntity/PostTopic.
        # Prefer that source when present so the overview keeps accurate post/comment counts,
        # even if compatibility ThreadAnalysisResult rows have been backfilled for pipeline pages.
        fallback = _classic_pipeline_overview(session, run_id)
        if fallback:
            return fallback

        # Load all TARs for this run
        all_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id
        ).filter(
            (ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")
        ).all()

        if not all_rows:
            return {
                "total_threads": 0, "total_posts": 0, "total_comments": 0,
                "date_range": {"min": None, "max": None},
                "subreddits": [], "entities": [], "tags": [],
                "sentiment_dist": [], "daily_volume": [],
            }

        # Group rows by type
        es_rows = [r for r in all_rows if r.analysis_type == "entity_sentiment"]
        tt_rows = [r for r in all_rows if r.analysis_type == "topic_tagging"]

        # Unique thread URLs
        thread_urls = set()
        for r in all_rows:
            if r.source_url:
                thread_urls.add(r.source_url)

        # --- Post/Comment/Thread counts from entity_sentiment items ---
        total_posts = 0
        total_comments = 0
        total_threads = len(thread_urls)

        # --- Subreddit breakdown from URLs ---
        sub_counts = defaultdict(int)
        for url in thread_urls:
            s = _extract_subreddit(url)
            if s:
                sub_counts[s] += 1

        # --- Entity breakdown ---
        entity_data = defaultdict(lambda: {"count": 0, "pos": 0, "neg": 0, "neu": 0})
        for row in es_rows:
            result = _safe_parse_result(row.result_json)
            if not result: continue
            for it in result.get("items") or []:
                ent = it.get("entity", "")
                st = it.get("source_type", "")
                if st == "thread" or st == "post":
                    total_posts += 1
                elif st == "comment":
                    total_comments += 1
                if not ent:
                    continue
                entity_data[ent]["count"] += 1
                label = it.get("sentiment", "neutral")
                if label == "positive":
                    entity_data[ent]["pos"] += 1
                elif label == "negative":
                    entity_data[ent]["neg"] += 1
                else:
                    entity_data[ent]["neu"] += 1

        entities = sorted([
            {"name": e, "count": d["count"], "positive": d["pos"], "negative": d["neg"], "neutral": d["neu"]}
            for e, d in entity_data.items()
        ], key=lambda x: -x["count"])[:50]

        # --- Tag breakdown ---
        run = session.query(AnalysisRun).get(run_id)
        use_cons = run.has_consolidated_tags == 1 if run else False
        tag_counts = defaultdict(int)
        for tr in tt_rows:
            res = _safe_parse_result(tr.result_json)
            if not res: continue
            for it in (res.get("items") or []):
                tag = (it.get("consolidated_tag") if use_cons else None) or it.get("tag", "")
                if tag:
                    tag_counts[tag] += 1
        tags = sorted(
            [{"name": t, "count": c} for t, c in tag_counts.items()],
            key=lambda x: -x["count"]
        )[:50]

        # --- Date range + daily volume (from RawPosts) ---
        url_list = list(thread_urls)
        rp_data = session.query(
            RawPost.source_created_date
        ).filter(
            RawPost.source_url.in_(url_list),
            RawPost.source_created_date.isnot(None),
        ).all()

        dates = [str(r[0])[:10] for r in rp_data if r[0]]
        date_min = min(dates) if dates else None
        date_max = max(dates) if dates else None

        daily = defaultdict(int)
        for d in dates:
            daily[d] += 1
        daily_volume = sorted(
            [{"date": d, "count": c} for d, c in daily.items()],
            key=lambda x: x["date"]
        )

        # --- Sentiment distribution (from entity_sentiment items) ---
        sent_dist = defaultdict(int)
        _SENT_NORMALIZE = {
            "positive": "positive", "negative": "negative", "neutral": "neutral", "mixed": "mixed",
            "very positive": "positive", "slightly positive": "positive", "mildly positive": "positive",
            "very negative": "negative", "slightly negative": "negative", "mildly negative": "negative",
        }
        for row in es_rows:
            result = _safe_parse_result(row.result_json)
            if not result: continue
            for it in result.get("items") or []:
                raw_label = (it.get("sentiment") or "neutral").strip().lower()
                label = _SENT_NORMALIZE.get(raw_label, "neutral" if "neutral" in raw_label else
                         "positive" if "positive" in raw_label else
                         "negative" if "negative" in raw_label else "mixed")
                sent_dist[label] += 1
        sentiment_dist = [{"label": k, "count": v} for k, v in sent_dist.items()]

        return {
            "total_threads": total_threads,
            "total_posts": total_posts,
            "total_comments": total_comments,
            "date_range": {"min": date_min, "max": date_max},
            "subreddits": sorted(
                [{"name": s, "count": c} for s, c in sub_counts.items()],
                key=lambda x: -x["count"]
            ),
            "entities": entities,
            "tags": tags,
            "sentiment_dist": sentiment_dist,
            "daily_volume": daily_volume,
            "has_consolidated_tags": use_cons,
        }
    finally:
        session.close()


# ------------------------------------------------------------------
#  Sentiment Cluster HTML Export
# ------------------------------------------------------------------

def _html_escape(text: str) -> str:
    """Escape HTML special characters."""
    return (text or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def _sentiment_color(score):
    if score is None:
        return "#888"
    if score > 0.3:
        return "#52c41a"
    if score < -0.3:
        return "#ff4d4f"
    return "#888"


def _build_cluster_html(
    entity: str,
    polarity: str,
    groups: list,
    item_count: int,
    thread_data: dict,
) -> str:
    """Build an HTML section for one cluster polarity (negative or positive)."""
    if not groups:
        return ""

    pol_label = "Negative" if polarity == "low" else "Positive"
    pol_color = "#ff4d4f" if polarity == "low" else "#52c41a"
    pol_arrow = "&#9660;" if polarity == "low" else "&#9650;"

    sections = []
    for g in groups:
        name = _html_escape(g.get("name", ""))
        count = g.get("count", 0)
        avg = g.get("avg_score", 0)
        summary = _html_escape(g.get("summary", ""))
        sample_ctxs = g.get("sample_contexts", [])
        urls = g.get("source_urls", [])

        # Build thread cards if we have thread data
        thread_cards = []
        for url in urls:
            td = thread_data.get(url)
            if not td:
                thread_cards.append(
                    f'<div class="thread-card"><a href="{_html_escape(url)}" target="_blank" rel="noopener">{_html_escape(url)}</a></div>'
                )
                continue
            title = _html_escape(td.get("title", "(no title)"))
            body = _html_escape(td.get("body", "")[:2000])
            author = _html_escape(td.get("author", ""))
            sub = _html_escape(td.get("subreddit", ""))
            score = td.get("score", 0)
            num_comments = td.get("num_comments", 0)
            date = td.get("source_created_date", "")

            card = f'''<div class="thread-card">
  <div class="thread-header">
    <a href="{_html_escape(url)}" target="_blank" rel="noopener" class="thread-title">{title}</a>
    <span class="thread-meta">r/{sub} &middot; u/{author} &middot; {date} &middot; &#9650;{score} &middot; {num_comments} comments</span>
  </div>
  <div class="thread-body">{body}</div>'''

            comments = td.get("comments", [])
            if comments:
                card += '\n  <details class="comments-section"><summary>Comments ({count})</summary>'.format(count=len(comments))
                for c in comments[:30]:
                    cbody = _html_escape((c.get("body", "") or "")[:500])
                    cauthor = _html_escape(c.get("author", ""))
                    cscore = c.get("score", 0)
                    depth = c.get("depth", 0)
                    margin = min(depth * 20, 80)
                    card += f'\n    <div class="comment" style="margin-left:{margin}px"><span class="comment-meta">u/{cauthor} &middot; &#9650;{cscore}</span><div>{cbody}</div></div>'
                card += '\n  </details>'

            card += '\n</div>'
            thread_cards.append(card)

        threads_html = "\n".join(thread_cards) if thread_cards else '<div class="no-data">No thread data available</div>'

        # Sample contexts as fallback / supplementary
        ctx_html = ""
        if sample_ctxs:
            ctx_items = "\n".join(
                f'<div class="sample-ctx" style="border-left:3px solid {pol_color}">{_html_escape(c)}</div>'
                for c in sample_ctxs
            )
            ctx_html = f'<details class="sample-section"><summary>Sample Contexts ({len(sample_ctxs)})</summary>{ctx_items}</details>'

        sections.append(f'''
<div class="cluster-group">
  <div class="cluster-header" onclick="this.parentElement.classList.toggle('collapsed')">
    <span class="cluster-count" style="background:{pol_color}">{count}</span>
    <span class="cluster-name">{name}</span>
    <span class="cluster-avg" style="color:{pol_color}">avg {avg:.2f}</span>
    <span class="toggle-icon">&#9660;</span>
  </div>
  <div class="cluster-body">
    {f'<div class="cluster-summary">{summary}</div>' if summary else ''}
    {ctx_html}
    <div class="threads-section">
      <h4>Threads ({len(urls)})</h4>
      {threads_html}
    </div>
  </div>
</div>''')

    return f'''
<div class="polarity-section">
  <h2 style="color:{pol_color}">{pol_arrow} {pol_label} Sentiment Clusters — {_html_escape(entity)} ({item_count} items)</h2>
  {"".join(sections)}
</div>'''


_EXPORT_CSS = """
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f5f5f5; color: #333; padding: 24px; max-width: 1200px; margin: 0 auto; }
h1 { font-size: 22px; margin-bottom: 8px; }
h2 { font-size: 18px; margin: 24px 0 12px; padding-bottom: 6px; border-bottom: 2px solid #eee; }
h4 { font-size: 13px; color: #666; margin: 12px 0 8px; }
.export-meta { color: #888; font-size: 12px; margin-bottom: 24px; }
.search-box { width: 100%; padding: 8px 12px; border: 1px solid #ddd; border-radius: 4px; font-size: 14px; margin-bottom: 16px; }
.polarity-section { background: #fff; border-radius: 8px; padding: 16px 20px; margin-bottom: 20px; box-shadow: 0 1px 3px rgba(0,0,0,0.08); }
.cluster-group { border: 1px solid #eee; border-radius: 6px; margin-bottom: 10px; overflow: hidden; }
.cluster-group.collapsed .cluster-body { display: none; }
.cluster-group.collapsed .toggle-icon { transform: rotate(-90deg); }
.cluster-header { display: flex; align-items: center; gap: 10px; padding: 10px 14px; cursor: pointer; background: #fafafa; user-select: none; }
.cluster-header:hover { background: #f0f0f0; }
.cluster-count { display: inline-block; min-width: 36px; text-align: center; padding: 2px 8px; border-radius: 4px; color: #fff; font-size: 12px; font-weight: 600; }
.cluster-name { font-weight: 600; font-size: 14px; flex: 1; }
.cluster-avg { font-size: 12px; }
.toggle-icon { font-size: 10px; color: #999; transition: transform 0.2s; }
.cluster-body { padding: 12px 14px; }
.cluster-summary { font-size: 13px; color: #555; margin-bottom: 10px; line-height: 1.5; }
.sample-section { margin-bottom: 10px; }
.sample-section summary { font-size: 12px; color: #888; cursor: pointer; margin-bottom: 6px; }
.sample-ctx { font-size: 12px; color: #666; padding: 4px 8px; margin-bottom: 4px; }
.threads-section { }
.thread-card { border: 1px solid #eee; border-radius: 4px; padding: 10px 12px; margin-bottom: 8px; background: #fafafa; }
.thread-header { margin-bottom: 6px; }
.thread-title { font-weight: 600; font-size: 13px; color: #1a0dab; text-decoration: none; }
.thread-title:hover { text-decoration: underline; }
.thread-meta { display: block; font-size: 11px; color: #999; margin-top: 2px; }
.thread-body { font-size: 12px; color: #555; line-height: 1.5; white-space: pre-wrap; word-break: break-word; max-height: 200px; overflow: hidden; position: relative; }
.thread-body::after { content: ''; position: absolute; bottom: 0; left: 0; right: 0; height: 40px; background: linear-gradient(transparent, #fafafa); }
.comments-section { margin-top: 8px; }
.comments-section summary { font-size: 12px; color: #888; cursor: pointer; }
.comment { padding: 6px 8px; margin-top: 4px; border-left: 2px solid #ddd; font-size: 12px; }
.comment-meta { font-size: 11px; color: #999; display: block; margin-bottom: 2px; }
.no-data { color: #ccc; font-size: 12px; padding: 8px; }
.hidden { display: none !important; }
@media print { body { background: #fff; } .search-box { display: none; } }
"""

_EXPORT_JS = """
document.getElementById('searchBox').addEventListener('input', function(e) {
  var q = e.target.value.toLowerCase();
  document.querySelectorAll('.thread-card').forEach(function(card) {
    var text = card.textContent.toLowerCase();
    card.classList.toggle('hidden', q && !text.includes(q));
  });
  document.querySelectorAll('.sample-ctx').forEach(function(ctx) {
    var text = ctx.textContent.toLowerCase();
    ctx.classList.toggle('hidden', q && !text.includes(q));
  });
});
"""


@router.get("/export-clusters-html")
def export_clusters_html(
    run_id: int = Query(...),
    entity: str = Query(..., description="Entity name"),
    polarity: str = Query("both", description="low|high|both"),
    source_level: str = Query("post", description="post|comment"),
    project_id: int = Query(...),
):
    """Export sentiment clusters as a self-contained HTML file with threads and comments."""
    import os
    from pathlib import Path as _Path
    from fastapi.responses import HTMLResponse

    # Load cluster data
    data_dir = _Path(__file__).resolve().parents[3] / "data"
    cluster_file = data_dir / "logs" / "meta_analysis" / str(run_id) / "sentiment_clusters.json"
    if not cluster_file.exists():
        raise HTTPException(404, "No sentiment clusters found for this run")

    clusters = json_module.loads(cluster_file.read_text(encoding="utf-8"))
    entity_data = clusters.get(entity)
    if not entity_data:
        raise HTTPException(404, f"No clusters found for entity: {entity}")

    # Collect all source_urls from the relevant cluster groups
    all_urls = set()
    polarities = ["low", "high"] if polarity == "both" else [polarity]
    for pol in polarities:
        bucket = entity_data.get(f"{source_level}_{pol}", {})
        for g in bucket.get("groups", []):
            all_urls.update(g.get("source_urls", []))

    # Fetch thread content for all URLs
    thread_data = {}
    if all_urls:
        session = get_session()
        try:
            # Use the thread-content cache builder
            cache = _build_thread_index(project_id, session)
            import re as _re
            def _norm_url(url):
                return _re.sub(r'^https?://(old|www|new)\.reddit\.com', '', url).rstrip('/').lower() if url else ""

            for url in all_urls:
                norm = _norm_url(url)
                item = cache.get(norm) if norm else None
                if item:
                    comments = []
                    for c in item.get("comments", [])[:30]:
                        comments.append({
                            "comment_id": c.get("comment_id") or c.get("id", ""),
                            "author": c.get("author", ""),
                            "body": c.get("body", ""),
                            "score": c.get("score", 0),
                            "depth": c.get("depth", 0),
                        })
                    thread_data[url] = {
                        "title": item.get("title", ""),
                        "body": item.get("body", ""),
                        "author": item.get("author", ""),
                        "subreddit": item.get("subreddit", ""),
                        "score": item.get("score", 0),
                        "num_comments": item.get("num_comments", 0),
                        "source_created_date": item.get("source_created_date", ""),
                        "comments": comments,
                    }
                else:
                    # Fallback: try RawPost
                    post = session.query(RawPost).filter_by(source_url=url).first()
                    if post:
                        thread_data[url] = {
                            "title": post.title or "",
                            "body": post.snippet or "",
                            "author": post.author or "",
                            "subreddit": post.subreddit or "",
                            "score": post.score or 0,
                            "num_comments": post.num_comments or 0,
                            "source_created_date": str(post.source_created_date) if post.source_created_date else "",
                            "comments": [],
                        }
        finally:
            session.close()

    # Build HTML sections
    body_sections = []
    for pol in polarities:
        bucket = entity_data.get(f"{source_level}_{pol}", {})
        groups = bucket.get("groups", [])
        item_count = bucket.get("item_count", 0)
        section_html = _build_cluster_html(entity, pol, groups, item_count, thread_data)
        if section_html:
            body_sections.append(section_html)

    from datetime import datetime, timezone
    now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    pol_label = {"low": "Negative", "high": "Positive", "both": "All"}[polarity]
    level_label = source_level.capitalize()

    html = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Sentiment Clusters — {_html_escape(entity)} ({pol_label} / {level_label})</title>
<style>{_EXPORT_CSS}</style>
</head>
<body>
<h1>Sentiment Clusters — {_html_escape(entity)}</h1>
<div class="export-meta">
  {pol_label} clusters &middot; {level_label}-level &middot; Run #{run_id} &middot; Exported {now} &middot; {len(all_urls)} threads
</div>
<input type="text" id="searchBox" class="search-box" placeholder="Search threads and comments..." />
{"".join(body_sections)}
<script>{_EXPORT_JS}</script>
</body>
</html>"""

    return HTMLResponse(
        content=html,
        headers={
            "Content-Disposition": f'attachment; filename="clusters_{_html_escape(entity).replace(" ", "_")}_{polarity}_{source_level}.html"',
        },
    )
