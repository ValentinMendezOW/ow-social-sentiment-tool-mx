"""
Run a combined pipeline + classic analysis from the command line.

This mirrors the /api/jobs/run-combined endpoint so long-running analyses can be
reproduced without keeping the browser/API process alive.
"""
import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from src.api.routes.jobs import _run_combined_analysis  # noqa: E402
from src.db.models import AnalysisRun, Project, Topic, get_session, init_db  # noqa: E402
from src.db.store import DATA_DIR  # noqa: E402


DEFAULT_CLASSIC_STEPS = ["sentiment", "keywords", "topics", "summarize"]


def _json_or_empty(raw: str | None) -> dict:
    if not raw:
        return {}
    try:
        return json.loads(raw)
    except Exception:
        return {}


def _create_run(project_id: int, run_name: str, classic_steps: list[str], job_ids: list[str]) -> int:
    session = get_session()
    try:
        project = session.query(Project).get(project_id)
        if not project:
            raise SystemExit(f"Project {project_id} not found")

        pipeline_cfg = _json_or_empty(project.pipeline_config)
        combined_steps = []
        if pipeline_cfg.get("analyses"):
            combined_steps.append("pipeline")
        combined_steps.extend(classic_steps)

        config_snapshot = {
            "target_company": project.target_company or "",
            "target_aliases": project.get_target_aliases(),
            "competitors": project.get_competitors(),
            "competitor_aliases": project.get_competitor_aliases(),
            "aspect_categories": project.get_aspect_categories(),
            "analysis_guidance": project.analysis_guidance or "",
            "pipeline_config": pipeline_cfg if pipeline_cfg.get("analyses") else {},
            "job_ids": job_ids,
        }

        topics = session.query(Topic).filter_by(project_id=project_id).all()
        topic_snapshot = [
            {
                "id": topic.id,
                "name": topic.name,
                "source": topic.source,
                "rules_json": topic.rules_json,
                "group_name": topic.group_name,
            }
            for topic in topics
        ]

        if not run_name:
            run_count = session.query(AnalysisRun).filter_by(project_id=project_id).count()
            run_name = f"Combined #{run_count + 1}"

        run = AnalysisRun(
            project_id=project_id,
            name=run_name,
            status="pending",
            steps=json.dumps(combined_steps),
            config_snapshot=json.dumps(config_snapshot),
            topic_snapshot=json.dumps(topic_snapshot),
            log_file="",
        )
        session.add(run)
        session.commit()
        return int(run.id)
    finally:
        session.close()


def _init_status_files(project_id: int, run_id: int, run_name: str, classic_steps: list[str]) -> None:
    logs_dir = DATA_DIR / "logs"
    logs_dir.mkdir(parents=True, exist_ok=True)
    for log_name in [f"pipeline_{project_id}.log", f"analysis_{project_id}.log"]:
        log_path = logs_dir / log_name
        if log_path.exists():
            log_path.write_text("", encoding="utf-8")

    (logs_dir / f"pipeline_{project_id}_status.json").write_text(
        json.dumps(
            {
                "step": None,
                "state": "starting",
                "run_id": run_id,
                "run_name": run_name,
                "progress": 0,
                "total": 0,
            }
        ),
        encoding="utf-8",
    )
    (logs_dir / f"analysis_{project_id}_status.json").write_text(
        json.dumps(
            {
                "step": None,
                "state": "waiting",
                "steps": classic_steps,
                "completed_steps": [],
                "run_id": run_id,
                "run_name": run_name,
            }
        ),
        encoding="utf-8",
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Run combined analysis for a project/job selection")
    parser.add_argument("--project-id", type=int, required=True)
    parser.add_argument("--run-id", type=int, default=0, help="Reuse an existing pending AnalysisRun")
    parser.add_argument("--run-name", default="")
    parser.add_argument("--job-id", action="append", default=[], help="Scope analysis to this scrape job; repeatable")
    parser.add_argument("--classic-step", action="append", default=[], help="Classic step; repeatable")
    parser.add_argument("--skip-pipeline", action="store_true")
    parser.add_argument("--skip-classic", action="store_true")
    parser.add_argument("--use-llm-topics", action="store_true")
    parser.add_argument("--use-preview", action="store_true")
    parser.add_argument("--sample-size", type=int, default=0)
    parser.add_argument("--continue-run-id", type=int, default=0)
    args = parser.parse_args()

    init_db()
    classic_steps = [] if args.skip_classic else (args.classic_step or DEFAULT_CLASSIC_STEPS)

    run_id = args.run_id or _create_run(args.project_id, args.run_name, classic_steps, args.job_id)
    run_name = args.run_name or f"Run {run_id}"
    _init_status_files(args.project_id, run_id, run_name, classic_steps)
    print(f"RUN_ID={run_id}", flush=True)

    _run_combined_analysis(
        args.project_id,
        run_id,
        classic_steps,
        args.use_llm_topics,
        args.use_preview,
        not args.skip_pipeline,
        not args.skip_classic,
        args.sample_size,
        args.continue_run_id,
        args.job_id,
    )


if __name__ == "__main__":
    main()
