"""
Apply the Mexico banking project and Reddit scrape profile to the local DB.

Usage:
    python scripts/apply_mx_banking_profile.py
    python scripts/apply_mx_banking_profile.py --create-job
    python scripts/apply_mx_banking_profile.py --update-latest-job
"""
import argparse
import json
import sys
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from src.db.models import Project, ScrapeJob, get_session, init_db  # noqa: E402


PROJECT_CONFIG = ROOT / "configs" / "mx_banking_project.json"
REDDIT_CONFIG = ROOT / "configs" / "mx_banking_reddit.json"
PIPELINE_CONFIG = ROOT / "configs" / "mx_banking_pipeline.json"


def load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def apply_profile(create_job: bool = False, update_latest_job: bool = False) -> tuple[int, str | None]:
    init_db()
    project_cfg = load_json(PROJECT_CONFIG)
    reddit_cfg = load_json(REDDIT_CONFIG)
    pipeline_cfg = load_json(PIPELINE_CONFIG) if PIPELINE_CONFIG.exists() else {}

    session = get_session()
    created_job_id = None
    try:
        project = session.query(Project).filter_by(name=project_cfg["name"]).first()
        if not project:
            project = Project(name=project_cfg["name"])
            session.add(project)
            session.flush()

        project.description = project_cfg.get("description", "")
        project.target_company = project_cfg.get("target_company", "")
        project.set_target_aliases(project_cfg.get("target_aliases", []))
        project.set_competitors(project_cfg.get("competitors", []))
        project.set_competitor_aliases(project_cfg.get("competitor_aliases", {}))
        project.set_aspect_categories(project_cfg.get("aspect_categories", []))
        project.analysis_guidance = project_cfg.get("analysis_guidance", "")
        project.set_scrape_config(reddit_cfg)
        if pipeline_cfg:
            project.pipeline_config = json.dumps(pipeline_cfg)

        if update_latest_job:
            latest = (
                session.query(ScrapeJob)
                .filter_by(project_id=project.id, source_type="reddit")
                .order_by(ScrapeJob.created_at.desc())
                .first()
            )
            if latest:
                latest.source_config = json.dumps(reddit_cfg)
                latest.default_entity = project.target_company
                latest.default_geography = "Mexico"

        if create_job:
            job = ScrapeJob(
                id=str(uuid.uuid4()),
                project_id=project.id,
                nickname="Expanded Mexico banking Reddit discovery",
                source_type="reddit",
                source_subtype="search",
                source_config=json.dumps(reddit_cfg),
                default_entity=project.target_company,
                default_geography="Mexico",
                status="pending",
                phase="discover",
            )
            session.add(job)
            created_job_id = job.id

        session.commit()
        return project.id, created_job_id
    finally:
        session.close()


def main():
    parser = argparse.ArgumentParser(description="Apply Mexico banking profile to the local database")
    parser.add_argument("--create-job", action="store_true", help="Create a pending Reddit job with the expanded profile")
    parser.add_argument("--update-latest-job", action="store_true", help="Update the latest Reddit job for the project")
    args = parser.parse_args()

    project_id, job_id = apply_profile(
        create_job=args.create_job,
        update_latest_job=args.update_latest_job,
    )
    print(f"Updated project {project_id} with Mexico banking profile.")
    if job_id:
        print(f"Created pending Reddit job {job_id}.")


if __name__ == "__main__":
    main()
