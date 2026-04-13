"""One-off script to extract and count all topic tags from analysis results."""
import json, sqlite3
from collections import Counter

conn = sqlite3.connect("data/db.sqlite")
c = conn.cursor()

c.execute(
    "SELECT result_json FROM thread_analysis_results "
    "WHERE analysis_type='topic_tagging' AND analysis_run_id IN (5, 6) "
    "AND result_json != '' AND (error = '' OR error IS NULL)"
)

tag_counts = Counter()
for (rj,) in c.fetchall():
    try:
        data = json.loads(rj)
        items = data.get("items", [])
        for item in items:
            tag = item.get("tag", "").strip()
            if tag:
                tag_counts[tag] += 1
    except Exception:
        pass

print(f"Total unique tags: {len(tag_counts)}")

print("\n=== Tags with count >= 5 ===")
for tag, count in sorted(tag_counts.items(), key=lambda x: -x[1]):
    if count >= 5:
        print(f"  {count:4d}  {tag}")

print(f"\n(Tags with count 2-4: {sum(1 for v in tag_counts.values() if 2 <= v <= 4)} tags)")
print(f"(Tags with count=1: {sum(1 for v in tag_counts.values() if v == 1)} tags)")

conn.close()
