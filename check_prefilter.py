import json, sqlite3
conn = sqlite3.connect("data/db.sqlite")
c = conn.cursor()
c.execute("SELECT pipeline_config FROM projects WHERE id=2")
cfg = json.loads(c.fetchone()[0])

pfs = cfg.get("prefilters", [])
print("Prefilters:")
for pf in pfs:
    print(f"  id={pf['id']}, name={pf.get('name','')}, tag_ids={pf.get('tag_ids',[])}, match_mode={pf.get('match_mode','any')}")

print("\nAnalyses with prefilter assigned:")
for a in cfg.get("analyses", []):
    if a.get("prefilter"):
        print(f"  {a['id']} ({a['type']}) -> prefilter={a['prefilter']}")

print("\nAnalyses WITHOUT prefilter:")
for a in cfg.get("analyses", []):
    if not a.get("prefilter") and a.get("enabled"):
        print(f"  {a['id']} ({a['type']}) -> no prefilter")

# Check tag definitions referenced
tag_ids = set()
for pf in pfs:
    tag_ids.update(pf.get("tag_ids", []))
if tag_ids:
    print(f"\nReferenced tag definitions:")
    for tid in tag_ids:
        c.execute("SELECT id, name, method, total_tagged, total_matched, data_source FROM tag_definitions WHERE id=?", (tid,))
        row = c.fetchone()
        if row:
            print(f"  Tag {row[0]}: '{row[1]}' method={row[2]} tagged={row[3]} matched={row[4]} source={row[5]}")

conn.close()
