"""
Topic CRUD routes — list, create, update, delete topics, bulk CSV upload.
"""
import csv
import io
import json
from typing import Optional
from fastapi import APIRouter, Query, UploadFile, File, HTTPException
from pydantic import BaseModel
from ...db.models import get_session, Topic, PostTopic

router = APIRouter()


class SuggestTopicsRequest(BaseModel):
    project_id: int
    sample_size: int = 30
    include_all_content: bool = False  # False=title/snippet only, True=post body + comments
    max_topics: int = 10


class TopicConfigItem(BaseModel):
    name: str
    description: str = ""
    group_name: str = ""
    rules_json: str = ""
    source: str = "manual"


class ImportTopicsConfigRequest(BaseModel):
    project_id: int
    topics: list[TopicConfigItem]
    replace: bool = True


@router.get("")
def list_topics(
    project_id: int = Query(...),
    source: Optional[str] = Query(None, description="manual, llm, or all"),
):
    """List topics for a project."""
    session = get_session()
    try:
        q = session.query(Topic).filter(Topic.project_id == project_id)
        if source and source != "all":
            q = q.filter(Topic.source == source)
        q = q.order_by(Topic.group_name, Topic.name)
        topics = q.all()
        return [
            {
                "id": t.id,
                "name": t.name,
                "description": t.description or "",
                "group_name": t.group_name or "",
                "rules_json": t.rules_json or "",
                "source": t.source,
                "version": t.version,
                "post_count": session.query(PostTopic).filter(PostTopic.topic_id == t.id).count(),
            }
            for t in topics
        ]
    finally:
        session.close()


@router.post("")
def create_topic(body: dict):
    """Create a new manual topic."""
    session = get_session()
    try:
        topic = Topic(
            project_id=body["project_id"],
            name=body["name"],
            description=body.get("description", ""),
            group_name=body.get("group_name", ""),
            rules_json=body.get("rules_json", ""),
            source="manual",
        )
        session.add(topic)
        session.commit()
        return {"id": topic.id, "name": topic.name}
    except Exception as e:
        session.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        session.close()


@router.put("/{topic_id}")
def update_topic(topic_id: int, body: dict):
    """Update a topic's name, description, group, or rules."""
    session = get_session()
    try:
        topic = session.query(Topic).get(topic_id)
        if not topic:
            raise HTTPException(status_code=404, detail="Topic not found")
        if "name" in body:
            topic.name = body["name"]
        if "description" in body:
            topic.description = body["description"]
        if "group_name" in body:
            topic.group_name = body["group_name"]
        if "rules_json" in body:
            topic.rules_json = body["rules_json"]
        session.commit()
        return {"id": topic.id, "name": topic.name}
    except HTTPException:
        raise
    except Exception as e:
        session.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        session.close()


@router.delete("/{topic_id}")
def delete_topic(topic_id: int):
    """Delete a topic and its post associations."""
    session = get_session()
    try:
        topic = session.query(Topic).get(topic_id)
        if not topic:
            raise HTTPException(status_code=404, detail="Topic not found")
        # Delete post_topics first (cascade may not trigger with raw query)
        session.query(PostTopic).filter(PostTopic.topic_id == topic_id).delete()
        session.delete(topic)
        session.commit()
        return {"deleted": topic_id}
    except HTTPException:
        raise
    except Exception as e:
        session.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        session.close()


@router.post("/upload-csv")
async def upload_topics_csv(
    project_id: int = Query(...),
    file: UploadFile = File(...),
):
    """
    Bulk upload topics from CSV. Expected columns:
    name, group_name, description, rules_json
    Duplicate names within the project are skipped.
    """
    if not file.filename or not file.filename.endswith(".csv"):
        raise HTTPException(status_code=400, detail="File must be a .csv")

    content = await file.read()
    text = content.decode("utf-8-sig")  # Handle BOM
    reader = csv.DictReader(io.StringIO(text))

    required = {"name"}
    if not required.issubset(set(reader.fieldnames or [])):
        raise HTTPException(status_code=400, detail=f"CSV must have columns: {required}. Found: {reader.fieldnames}")

    session = get_session()
    try:
        existing_names = {t.name.lower() for t in session.query(Topic.name).filter(Topic.project_id == project_id).all()}
        created = 0
        skipped = 0

        for row in reader:
            name = (row.get("name") or "").strip()
            if not name or name.lower() in existing_names:
                skipped += 1
                continue

            topic = Topic(
                project_id=project_id,
                name=name,
                description=(row.get("description") or "").strip(),
                group_name=(row.get("group_name") or "").strip(),
                rules_json=(row.get("rules_json") or "").strip(),
                source="manual",
            )
            session.add(topic)
            existing_names.add(name.lower())
            created += 1

        session.commit()
        return {"created": created, "skipped": skipped}
    except Exception as e:
        session.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        session.close()


@router.get("/export-csv")
def export_topics_csv(project_id: int = Query(...)):
    """Export all topics for a project as CSV."""
    from fastapi.responses import StreamingResponse
    session = get_session()
    try:
        topics = (
            session.query(Topic)
            .filter(Topic.project_id == project_id)
            .order_by(Topic.group_name, Topic.name)
            .all()
        )
        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow(["name", "group_name", "description", "rules_json", "source"])
        for t in topics:
            writer.writerow([t.name, t.group_name or "", t.description or "", t.rules_json or "", t.source])
        output.seek(0)
        return StreamingResponse(
            iter([output.getvalue()]),
            media_type="text/csv",
            headers={"Content-Disposition": f"attachment; filename=topics_project_{project_id}.csv"},
        )
    finally:
        session.close()


@router.delete("/clear-all/{project_id}")
def clear_all_topics(project_id: int):
    """Delete ALL topics (and their PostTopic associations) for a project."""
    session = get_session()
    try:
        topic_ids = [t.id for t in session.query(Topic.id).filter(Topic.project_id == project_id).all()]
        if topic_ids:
            session.query(PostTopic).filter(PostTopic.topic_id.in_(topic_ids)).delete(synchronize_session=False)
            session.query(Topic).filter(Topic.id.in_(topic_ids)).delete(synchronize_session=False)
            session.commit()
        return {"deleted": len(topic_ids)}
    except Exception as e:
        session.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        session.close()


@router.post("/retag")
def retag_posts(project_id: int = Query(...)):
    """Re-run rule-based topic tagging on all posts for this project."""
    from ...analysis.topics import tag_posts_with_rules
    result = tag_posts_with_rules(project_id)
    return {"tagged": result}


@router.post("/suggest-llm")
def suggest_topics_llm(body: SuggestTopicsRequest):
    """Suggest LLM topics from a random sample of project threads and save as source='llm'."""
    from ...db.models import Project
    from ...analysis.sentiment import _build_project_context
    from ...analysis.topics import suggest_topics_two_stage

    if body.sample_size < 1:
        raise HTTPException(status_code=400, detail="sample_size must be >= 1")
    if body.max_topics < 3 or body.max_topics > 30:
        raise HTTPException(status_code=400, detail="max_topics must be between 3 and 30")

    session = get_session()
    project = session.query(Project).get(body.project_id)
    if not project:
        session.close()
        raise HTTPException(status_code=404, detail="Project not found")

    project_context = _build_project_context(
        target_company=str(project.target_company or ""),
        target_aliases=project.get_target_aliases(),
        competitors=project.get_competitors(),
        competitor_aliases=project.get_competitor_aliases(),
        guidance=str(project.analysis_guidance or ""),
    )
    session.close()

    out = suggest_topics_two_stage(
        project_id=body.project_id,
        sample_size=body.sample_size,
        include_all_content=body.include_all_content,
        max_topics=body.max_topics,
        project_context=project_context,
    )
    return {
        "detail": f"Suggested {len(out.get('categories', []))} topics from {out.get('sampled', 0)} sampled threads",
        **out,
    }


@router.post("/import-config")
def import_topics_config(body: ImportTopicsConfigRequest):
    """Import topic configuration in one payload (optionally replacing existing topics)."""
    session = get_session()
    try:
        if body.replace:
            topic_ids = [t.id for t in session.query(Topic.id).filter(Topic.project_id == body.project_id).all()]
            if topic_ids:
                session.query(PostTopic).filter(PostTopic.topic_id.in_(topic_ids)).delete(synchronize_session=False)
                session.query(Topic).filter(Topic.id.in_(topic_ids)).delete(synchronize_session=False)
                session.flush()

        existing = {
            str(t.name).strip().lower()
            for t in session.query(Topic.name).filter(Topic.project_id == body.project_id).all()
        }

        created = 0
        skipped = 0
        for t in body.topics:
            name = str(t.name or "").strip()
            if not name:
                skipped += 1
                continue
            key = name.lower()
            if key in existing:
                skipped += 1
                continue
            source = str(t.source or "manual").strip().lower()
            if source not in {"manual", "llm"}:
                source = "manual"
            topic = Topic(
                project_id=body.project_id,
                name=name,
                description=str(t.description or ""),
                group_name=str(t.group_name or ""),
                rules_json=str(t.rules_json or ""),
                source=source,
            )
            session.add(topic)
            existing.add(key)
            created += 1

        session.commit()
        return {"created": created, "skipped": skipped, "replace": body.replace}
    except Exception as e:
        session.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        session.close()
