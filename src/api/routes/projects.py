"""
Project CRUD routes.
"""
import json
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from ...db.models import get_session, Project

router = APIRouter()


class ProjectCreate(BaseModel):
    name: str
    description: str = ""
    target_company: str = ""
    target_aliases: list[str] = Field(default_factory=list)
    competitors: list[str] = Field(default_factory=list)
    competitor_aliases: dict[str, list[str]] = Field(default_factory=dict)
    aspect_categories: list[str] = Field(default_factory=list)
    scrape_config: dict = Field(default_factory=dict)
    analysis_guidance: str = ""


class ProjectOut(BaseModel):
    id: int
    name: str
    description: str
    target_company: str
    target_aliases: list[str]
    competitors: list[str]
    competitor_aliases: dict[str, list[str]]
    aspect_categories: list[str]
    scrape_config: dict = Field(default_factory=dict)
    analysis_guidance: str = ""


def _project_to_out(p: Project) -> dict:
    return {
        "id": p.id, "name": p.name, "description": p.description,
        "target_company": p.target_company,
        "target_aliases": p.get_target_aliases(),
        "competitors": p.get_competitors(),
        "competitor_aliases": p.get_competitor_aliases(),
        "aspect_categories": p.get_aspect_categories(),
        "scrape_config": p.get_scrape_config(),
        "analysis_guidance": p.analysis_guidance or "",
    }


@router.get("", response_model=list[ProjectOut])
def list_projects():
    session = get_session()
    projects = session.query(Project).all()
    result = [_project_to_out(p) for p in projects]
    session.close()
    return result


@router.post("", response_model=ProjectOut)
def create_project(data: ProjectCreate):
    session = get_session()
    project = Project(
        name=data.name,
        description=data.description,
        target_company=data.target_company,
    )
    project.set_target_aliases(data.target_aliases)
    project.set_competitors(data.competitors)
    project.set_competitor_aliases(data.competitor_aliases)
    project.set_aspect_categories(data.aspect_categories)
    project.set_scrape_config(data.scrape_config)
    project.analysis_guidance = data.analysis_guidance
    session.add(project)
    session.commit()
    session.refresh(project)
    result = _project_to_out(project)
    session.close()
    return result


@router.get("/{project_id}", response_model=ProjectOut)
def get_project(project_id: int):
    session = get_session()
    project = session.query(Project).get(project_id)
    if not project:
        session.close()
        raise HTTPException(status_code=404, detail="Project not found")
    result = _project_to_out(project)
    session.close()
    return result


@router.put("/{project_id}", response_model=ProjectOut)
def update_project(project_id: int, data: ProjectCreate):
    session = get_session()
    project = session.query(Project).get(project_id)
    if not project:
        session.close()
        raise HTTPException(status_code=404, detail="Project not found")
    project.name = data.name
    project.description = data.description
    project.target_company = data.target_company
    project.set_target_aliases(data.target_aliases)
    project.set_competitors(data.competitors)
    project.set_competitor_aliases(data.competitor_aliases)
    project.set_aspect_categories(data.aspect_categories)
    project.set_scrape_config(data.scrape_config)
    project.analysis_guidance = data.analysis_guidance
    session.commit()
    result = _project_to_out(project)
    session.close()
    return result


@router.delete("/{project_id}")
def delete_project(project_id: int):
    session = get_session()
    project = session.query(Project).get(project_id)
    if not project:
        session.close()
        raise HTTPException(status_code=404, detail="Project not found")
    session.delete(project)
    session.commit()
    session.close()
    return {"detail": "deleted"}
