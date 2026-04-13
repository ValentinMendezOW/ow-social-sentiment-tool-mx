import json, sys
sys.path.insert(0, '.')
from src.db.models import get_session, Project, AnalysisRun

s = get_session()
p = s.query(Project).get(2)
cfg = json.loads(p.pipeline_config or '{}')
print("Current project LLM Groups:")
for g in cfg.get('llm_groups', []):
    print(f"  Group {g['id']}: model={g['model']}, analyses={g.get('analyses', [])}")
print()

runs = s.query(AnalysisRun).filter_by(project_id=2).order_by(AnalysisRun.id.desc()).limit(5).all()
for r in runs:
    rc = json.loads(r.run_config or '{}')
    models = [g.get('model') for g in rc.get('llm_groups', [])]
    print(f"Run {r.id}: {r.name}, status={r.status}, models={models}")
s.close()
