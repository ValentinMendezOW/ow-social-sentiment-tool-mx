"""
Export a read-only API snapshot for the Vercel static frontend.

The generated files live under frontend/public/static-api so Vite copies them
into frontend/dist during a normal build. Run this after local scraping/analysis
finishes, then commit the generated snapshot and redeploy Vercel.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

ROOT = Path(__file__).resolve().parents[1]
PUBLIC_DIR = ROOT / "frontend" / "public"
DEFAULT_OUT_DIR = PUBLIC_DIR / "static-api"

if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


def _param_value(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    return str(value)


def _param_pairs(params: dict[str, Any] | None) -> list[tuple[str, str]]:
    pairs: list[tuple[str, str]] = []
    for key, value in (params or {}).items():
        if value is None:
            continue
        if isinstance(value, (list, tuple)):
            for item in value:
                if item is not None:
                    pairs.append((key, _param_value(item)))
        else:
            pairs.append((key, _param_value(value)))
    return sorted(pairs, key=lambda item: (item[0], item[1]))


def request_key(method: str, path: str, params: dict[str, Any] | None = None) -> str:
    query = urlencode(_param_pairs(params))
    return f"{method.upper()} {path}{'?' + query if query else ''}"


def response_filename(key: str) -> str:
    digest = hashlib.sha256(key.encode("utf-8")).hexdigest()[:12]
    slug = re.sub(r"[^a-z0-9]+", "-", key.lower()).strip("-")[:48]
    return f"responses/{slug}-{digest}.json"


def write_entry(
    out_dir: Path,
    entries: dict[str, str],
    path: str,
    params: dict[str, Any] | None,
    data: Any,
    method: str = "GET",
) -> str:
    key = request_key(method, path, params)
    rel = response_filename(key)
    target = out_dir / rel
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, separators=(",", ":"))
    entries[key] = rel
    return key


def capture(
    client: Any,
    out_dir: Path,
    entries: dict[str, str],
    path: str,
    params: dict[str, Any] | None = None,
    *,
    optional: bool = False,
) -> Any:
    normalized_params = {k: v for k, v in (params or {}).items() if v is not None}
    response = client.get(path, params={k: _param_value(v) for k, v in normalized_params.items()})
    label = request_key("GET", path, normalized_params)
    if response.status_code >= 400:
        msg = f"[warn] {label} -> HTTP {response.status_code}"
        if optional:
            print(msg)
            return None
        raise RuntimeError(msg + f": {response.text[:500]}")
    try:
        data = response.json()
    except ValueError:
        data = response.text
    write_entry(out_dir, entries, path, normalized_params, data)
    print(f"[ok] {label}")
    return data


def choose_project(projects: list[dict[str, Any]], project_id: int | None) -> dict[str, Any]:
    if project_id is not None:
        for project in projects:
            if project.get("id") == project_id:
                return project
        raise SystemExit(f"Project id {project_id} was not found")
    if not projects:
        raise SystemExit("No projects found in the local database")
    return projects[0]


def choose_run(runs: list[dict[str, Any]], run_id: int | None) -> dict[str, Any]:
    if run_id is not None:
        for run in runs:
            if run.get("id") == run_id:
                return run
        raise SystemExit(f"Run id {run_id} was not found")

    done = [r for r in runs if r.get("status") in {"done", "completed"}]
    llm_runs = [r for r in done if "heuristic" not in (r.get("name") or "").lower()]
    candidates = llm_runs or done or runs
    if not candidates:
        raise SystemExit("No analysis runs found for the selected project")
    return max(candidates, key=lambda r: int(r.get("id") or 0))


def configured_entities(project: dict[str, Any]) -> list[str]:
    entities: list[str] = []
    target = project.get("target_company")
    if target:
        entities.append(target)
    competitors = project.get("competitors") or []
    if isinstance(competitors, str):
        competitors = [c.strip() for c in competitors.split(",") if c.strip()]
    for entity in competitors:
        if entity and entity not in entities:
            entities.append(entity)
    return entities


def ensure_output_dir(out_dir: Path) -> None:
    resolved = out_dir.resolve()
    public_root = PUBLIC_DIR.resolve()
    try:
        resolved.relative_to(public_root)
    except ValueError as exc:
        raise SystemExit(f"Refusing to write outside frontend/public: {resolved}") from exc

    if resolved.exists():
        shutil.rmtree(resolved)
    resolved.mkdir(parents=True, exist_ok=True)


def export_snapshot(project_id: int | None, run_id: int | None, out_dir: Path) -> dict[str, Any]:
    from fastapi.testclient import TestClient
    from src.api.main import app

    ensure_output_dir(out_dir)
    entries: dict[str, str] = {}

    with TestClient(app) as client:
        capture(client, out_dir, entries, "/api/health")
        projects = capture(client, out_dir, entries, "/api/projects")
        project = choose_project(projects, project_id)
        pid = int(project["id"])

        all_runs_response = client.get("/api/jobs/analysis-runs", params={"project_id": str(pid)})
        all_runs_response.raise_for_status()
        all_runs = all_runs_response.json()
        selected_run = choose_run(all_runs, run_id)
        rid = int(selected_run["id"])

        # Keep the hosted snapshot pinned to one run so users do not select a run
        # whose API responses were not exported.
        write_entry(out_dir, entries, "/api/jobs/analysis-runs", {"project_id": pid}, [selected_run])

        has_consolidated = bool(selected_run.get("has_consolidated_tags"))
        entities = configured_entities(project)
        primary_entity = entities[0] if entities else None

        capture(client, out_dir, entries, "/api/jobs", {"project_id": pid}, optional=True)
        capture(client, out_dir, entries, f"/api/jobs/pipeline-results/{rid}")
        capture(client, out_dir, entries, "/api/jobs/meta-analysis/available-models", optional=True)
        capture(client, out_dir, entries, "/api/jobs/meta-analysis/status", {"run_id": rid}, optional=True)
        capture(client, out_dir, entries, "/api/jobs/meta-analysis/thread-index-status", {"project_id": pid}, optional=True)

        capture(client, out_dir, entries, f"/api/tags/{pid}", optional=True)
        capture(client, out_dir, entries, "/api/topics", {"project_id": pid}, optional=True)
        capture(client, out_dir, entries, "/api/overview/top-topics", {"project_id": pid, "limit": 100}, optional=True)

        capture(client, out_dir, entries, "/api/analysis/pipeline-overview", {"run_id": rid})
        capture(client, out_dir, entries, "/api/analysis/drilldown-entities", {"run_id": rid}, optional=True)
        capture(client, out_dir, entries, "/api/analysis/drilldown-entities", {"run_id": rid, "use_consolidated": True}, optional=True)

        default_posts = capture(
            client,
            out_dir,
            entries,
            "/api/analysis/posts-filtered",
            {"project_id": pid, "page": 1, "page_size": 25, "sort_by": "date", "sort_dir": "desc", "run_id": rid},
            optional=True,
        )
        capture(client, out_dir, entries, "/api/analysis/posts-filter-options", {"project_id": pid, "run_id": rid}, optional=True)
        for post in (default_posts or {}).get("posts", [])[:25]:
            capture(client, out_dir, entries, f"/api/posts/{post.get('id')}", {"project_id": pid}, optional=True)

        for bucket in ("daily", "weekly", "monthly"):
            for level in ("thread", "post", "comment", "all"):
                capture(client, out_dir, entries, "/api/analysis/pipeline-sentiment-trend", {"run_id": rid, "source_level": level, "bucket": bucket}, optional=True)
                capture(client, out_dir, entries, "/api/analysis/pipeline-entity-sentiment-trend", {"run_id": rid, "source_level": level, "bucket": bucket}, optional=True)
            capture(client, out_dir, entries, "/api/analysis/pipeline-topic-trends", {"run_id": rid, "bucket": bucket}, optional=True)
            if has_consolidated:
                capture(client, out_dir, entries, "/api/analysis/pipeline-topic-trends", {"run_id": rid, "bucket": bucket, "use_consolidated": True}, optional=True)
        capture(client, out_dir, entries, "/api/analysis/sentiment-trend", {"project_id": pid, "run_id": rid}, optional=True)

        for level in ("post", "comment", "all"):
            capture(client, out_dir, entries, "/api/jobs/meta-analysis/sentiment-clusters-tags", {"run_id": rid, "source_level": level}, optional=True)
            capture(client, out_dir, entries, "/api/jobs/meta-analysis/sentiment-clusters-discovery", {"run_id": rid, "source_level": level}, optional=True)
        capture(client, out_dir, entries, "/api/jobs/meta-analysis/sentiment-clusters", {"run_id": rid}, optional=True)

        for entity in entities:
            for level in ("post", "comment", "all"):
                capture(
                    client,
                    out_dir,
                    entries,
                    "/api/analysis/pipeline-entity-sentiment-summary",
                    {"run_id": rid, "entity": entity, "source_level": level},
                    optional=True,
                )
                capture(
                    client,
                    out_dir,
                    entries,
                    "/api/analysis/pipeline-sentiment-by-topic",
                    {"run_id": rid, "entities": entity, "source_level": level, "use_consolidated": has_consolidated},
                    optional=True,
                )

        for use_consolidated in (False, True) if has_consolidated else (False,):
            capture(client, out_dir, entries, "/api/analysis/pipeline-comention-topics", {"run_id": rid, "use_consolidated": use_consolidated}, optional=True)
            for x_mode in ("topics", "consolidated_tags") if use_consolidated else ("topics",):
                for metric in ("avg_score", "count", "net_sentiment"):
                    capture(
                        client,
                        out_dir,
                        entries,
                        "/api/analysis/pipeline-heatmap",
                        {"run_id": rid, "x_mode": x_mode, "metric": metric, "entities": "", "source_level": "all", "limit": 20},
                        optional=True,
                    )
        capture(client, out_dir, entries, "/api/analysis/heatmap-cell-insight", {"run_id": rid, "source_level": "all"}, optional=True)
        capture(client, out_dir, entries, "/api/analysis/pipeline-comention-subreddits", {"run_id": rid}, optional=True)

        for level in ("post", "comment", "all"):
            capture(client, out_dir, entries, "/api/jobs/meta-analysis/comention-pairs", {"run_id": rid, "source_level": level}, optional=True)
        capture(client, out_dir, entries, "/api/analysis/pipeline-comention-matrix", {"run_id": rid, "level": "post"}, optional=True)
        capture(client, out_dir, entries, "/api/analysis/comention-chat-history", {"project_id": pid, "run_id": rid}, optional=True)
        capture(
            client,
            out_dir,
            entries,
            "/api/analysis/comention-drilldown",
            {"project_id": pid, "layer_type": "words", "limit": 40, "min_count": 3, "run_id": rid},
            optional=True,
        )

        capture(client, out_dir, entries, "/api/analysis/dimension-summary", {"run_id": rid, "project_id": pid}, optional=True)
        capture(client, out_dir, entries, "/api/jobs/meta-analysis/dimension-cells", {"run_id": rid}, optional=True)
        capture(client, out_dir, entries, "/api/jobs/meta-analysis/dimension-cell-tags", {"run_id": rid}, optional=True)
        capture(client, out_dir, entries, "/api/analysis/dimension-chat-history", {"project_id": pid, "run_id": rid}, optional=True)
        capture(client, out_dir, entries, "/api/analysis/dimension-pair-comparisons", {"run_id": rid}, optional=True)

        for level in ("all", "post", "comment"):
            for use_consolidated in (False, True) if has_consolidated else (False,):
                capture(
                    client,
                    out_dir,
                    entries,
                    "/api/analysis/pipeline-entity-explorer",
                    {
                        "run_id": rid,
                        "source_level": level,
                        "subreddits": "",
                        "topics": "",
                        "search_term": "",
                        "use_consolidated": use_consolidated,
                    },
                    optional=True,
                )

        insights_runs = capture(client, out_dir, entries, "/api/analysis/insights-runs", {"run_id": rid}, optional=True) or []
        capture(client, out_dir, entries, "/api/analysis/insights-filters", {"run_id": rid}, optional=True)
        for item in insights_runs:
            capture(client, out_dir, entries, f"/api/analysis/insights-run-detail/{item.get('id')}", optional=True)

        comparison_runs = capture(client, out_dir, entries, "/api/analysis/comparison-runs", {"run_id": rid}, optional=True) or []
        for x_axis in ("tag", "entity"):
            capture(
                client,
                out_dir,
                entries,
                "/api/analysis/comparison-volume",
                {"run_id": rid, "x_axis": x_axis, "subreddits": "", "entities": "", "use_consolidated": False},
                optional=True,
            )
            if has_consolidated:
                capture(
                    client,
                    out_dir,
                    entries,
                    "/api/analysis/comparison-volume",
                    {"run_id": rid, "x_axis": x_axis, "subreddits": "", "entities": "", "use_consolidated": True},
                    optional=True,
                )
        for item in comparison_runs:
            capture(client, out_dir, entries, f"/api/analysis/comparison-run-detail/{item.get('id')}", optional=True)

        status = capture(client, out_dir, entries, "/api/jobs/semantic-map/status", {"run_id": rid}, optional=True)
        if status and status.get("has_umap"):
            capture(client, out_dir, entries, "/api/jobs/semantic-map/data", {"run_id": rid, "sample": 2000}, optional=True)
            capture(client, out_dir, entries, "/api/jobs/semantic-map/clusters", {"run_id": rid, "method": "dbscan", "sample": 2000}, optional=True)

    manifest = {
        "version": 1,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "project_id": int(project["id"]),
        "project_name": project.get("name"),
        "run_id": int(selected_run["id"]),
        "run_name": selected_run.get("name"),
        "entry_count": len(entries),
        "entries": entries,
    }
    with (out_dir / "manifest.json").open("w", encoding="utf-8") as fh:
        json.dump(manifest, fh, ensure_ascii=False, indent=2)
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description="Export a static API snapshot for Vercel")
    parser.add_argument("--project-id", type=int, default=None, help="Project id to export; defaults to the first project")
    parser.add_argument("--run-id", type=int, default=None, help="Analysis run id to export; defaults to latest non-heuristic done run")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT_DIR, help="Output directory under frontend/public")
    args = parser.parse_args()

    manifest = export_snapshot(args.project_id, args.run_id, args.out)
    print()
    print(f"Static snapshot exported to {args.out}")
    print(f"Project: {manifest['project_name']} (id {manifest['project_id']})")
    print(f"Run: {manifest['run_name']} (id {manifest['run_id']})")
    print(f"Entries: {manifest['entry_count']}")


if __name__ == "__main__":
    main()
