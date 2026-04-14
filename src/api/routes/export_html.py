"""
HTML export routes — generate self-contained, searchable HTML reports for every analysis page.

Each export includes:
  1. Summary / overview section
  2. First-level drill-down (collapsible sections)
  3. Pre-generated AI commentary (if available)
  4. Random sample of N threads with full content + comments
"""
import json as json_mod
import random
import re as _re
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, HTTPException, Query

from ...db.models import (
    get_session, RawPost, PostAnalysis, AnalysisRun, ThreadAnalysisResult,
)

router = APIRouter()

DATA_DIR = Path(__file__).resolve().parents[3] / "data"
EXPORT_DIR = DATA_DIR / "exports"
EXPORT_DIR.mkdir(parents=True, exist_ok=True)


# ===================================================================
#  Shared HTML infrastructure
# ===================================================================

def _h(text) -> str:
    """HTML-escape."""
    return (str(text) if text is not None else "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def _score_color(score):
    if score is None:
        return "#888888"
    if score > 0.3:
        return "#52c41a"
    if score < -0.3:
        return "#ff4d4f"
    return "#888888"


def _score_badge(score, label=None):
    if score is None:
        return ""
    color = _score_color(score)
    s = f"{score:+.2f}" if isinstance(score, float) else str(score)
    text = f"{_h(label)}: {s}" if label else s
    return f'<span class="badge" style="background:{color};color:#fff">{text}</span>'


def _sentiment_bar(pos, neg, neu, mix=0):
    total = (pos or 0) + (neg or 0) + (neu or 0) + (mix or 0)
    if total == 0:
        return ""
    parts = []
    for count, color, lbl in [(pos, "#52c41a", "pos"), (neu, "#8c8c8c", "neu"), (mix, "#faad14", "mix"), (neg, "#ff4d4f", "neg")]:
        if count and count > 0:
            pct = round(count / total * 100)
            parts.append(f'<div style="width:{pct}%;background:{color};min-width:2px" title="{lbl}: {count} ({pct}%)">'
                         f'{"" if pct < 8 else f"{pct}%"}</div>')
    return f'<div class="sent-bar">{"".join(parts)}</div>'


def _thread_card(td, source_url, max_body=2000, max_comments=30) -> str:
    """Render a thread card with body + nested comments."""
    if not td:
        return f'<div class="thread-card"><a href="{_h(source_url)}" target="_blank">{_h(source_url)}</a></div>'

    title = _h(td.get("title", "(no title)"))
    body = _h((td.get("body", "") or "")[:max_body])
    author = _h(td.get("author", ""))
    sub = _h(td.get("subreddit", ""))
    score = td.get("score", 0)
    nc = td.get("num_comments", 0)
    date = td.get("source_created_date", "")

    card = f'''<div class="thread-card">
<div class="thread-header">
  <a href="{_h(source_url)}" target="_blank" class="thread-title">{title}</a>
  <span class="thread-meta">r/{sub} &middot; u/{author} &middot; {_h(date)} &middot; &#9650;{score} &middot; {nc} comments</span>
</div>
<div class="thread-body">{body}</div>'''

    comments = td.get("comments", [])
    if comments:
        card += f'\n<details class="comments-section"><summary>Comments ({len(comments)})</summary>'
        for c in comments[:max_comments]:
            cbody = _h((c.get("body", "") or "")[:500])
            cauthor = _h(c.get("author", ""))
            cscore = c.get("score", 0)
            depth = c.get("depth", 0)
            margin = min(depth * 20, 80)
            card += (f'\n<div class="comment" style="margin-left:{margin}px">'
                     f'<span class="comment-meta">u/{cauthor} &middot; &#9650;{cscore}</span>'
                     f'<div>{cbody}</div></div>')
        card += '\n</details>'

    card += '\n</div>'
    return card


def _ai_box(title: str, content: str) -> str:
    """Render an AI commentary box."""
    if not content:
        return ""
    return f'<div class="ai-box"><div class="ai-title">{_h(title)}</div><div class="ai-body">{_h(content)}</div></div>'


def _collapsible(header_html: str, body_html: str, open_by_default=False) -> str:
    o = " open" if open_by_default else ""
    return f'<details class="drill-section"{o}><summary class="drill-header">{header_html}</summary><div class="drill-body">{body_html}</div></details>'


def _norm_url(url):
    return _re.sub(r'^https?://(old|www|new)\.reddit\.com', '', url or "").rstrip('/').lower()


def _extract_subreddit(url: str) -> str:
    m = _re.search(r'/r/([^/]+)', url or "")
    return m.group(1) if m else ""


# ---- Thread content fetcher (batch) ----

def _fetch_thread_contents(session, project_id: int, source_urls: list[str]) -> dict:
    """Batch-fetch thread content for a list of URLs. Returns {url: {title, body, comments, ...}}."""
    # Import the cached thread index builder from analysis routes
    from .analysis import _build_thread_index

    cache = _build_thread_index(project_id, session)
    result = {}
    for url in source_urls:
        norm = _norm_url(url)
        item = cache.get(norm)
        if item:
            comments = []
            for c in item.get("comments", [])[:30]:
                comments.append({
                    "author": c.get("author", ""),
                    "body": c.get("body", ""),
                    "score": c.get("score", 0),
                    "depth": c.get("depth", 0),
                })
            result[url] = {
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
            post = session.query(RawPost).filter_by(source_url=url).first()
            if post:
                result[url] = {
                    "title": post.title or "",
                    "body": post.snippet or "",
                    "author": post.author or "",
                    "subreddit": post.subreddit or "",
                    "score": post.score or 0,
                    "num_comments": post.num_comments or 0,
                    "source_created_date": str(post.source_created_date) if post.source_created_date else "",
                    "comments": [],
                }
    return result


def _sample_thread_urls(rows: list, n: int = 100) -> list[str]:
    """Pick up to n random unique source_urls from ThreadAnalysisResult rows."""
    all_urls = list({r.source_url for r in rows if r.source_url})
    if len(all_urls) <= n:
        return all_urls
    return random.sample(all_urls, n)


def _safe_parse(raw_json):
    if not raw_json:
        return {}
    try:
        p = json_mod.loads(raw_json)
        if not isinstance(p, dict):
            return {}
        for key in ("items", "comparisons", "dimensions", "flagged_comments"):
            val = p.get(key)
            if val is None:
                p[key] = []
            elif isinstance(val, list):
                p[key] = [v for v in val if isinstance(v, dict)]
        return p
    except Exception:
        return {}


def _load_meta_json(run_id: int, filename: str):
    path = DATA_DIR / "logs" / "meta_analysis" / str(run_id) / filename
    if not path.exists():
        return None
    try:
        return json_mod.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


# ---- HTML wrapper ----

_CSS = """
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f5f5f5;color:#333;padding:24px;max-width:1400px;margin:0 auto}
h1{font-size:22px;margin-bottom:4px}
h2{font-size:17px;margin:20px 0 8px;padding-bottom:4px;border-bottom:2px solid #eee}
h3{font-size:14px;margin:12px 0 6px}
h4{font-size:13px;color:#666;margin:10px 0 6px}
.meta{color:#888;font-size:12px;margin-bottom:20px}
.search-box{width:100%;padding:8px 12px;border:1px solid #ddd;border-radius:4px;font-size:14px;margin-bottom:16px;position:sticky;top:0;z-index:10;background:#fff}
.section{background:#fff;border-radius:8px;padding:16px 20px;margin-bottom:16px;box-shadow:0 1px 3px rgba(0,0,0,.08)}
.kpi-row{display:flex;gap:12px;flex-wrap:wrap;margin-bottom:16px}
.kpi{background:#fff;border-radius:6px;padding:12px 16px;min-width:120px;box-shadow:0 1px 2px rgba(0,0,0,.06);text-align:center}
.kpi-val{font-size:22px;font-weight:700}
.kpi-label{font-size:11px;color:#888;margin-top:2px}
.badge{display:inline-block;padding:2px 8px;border-radius:4px;font-size:11px;font-weight:600;margin:0 2px}
.sent-bar{display:flex;height:18px;border-radius:3px;overflow:hidden;font-size:10px;color:#fff;text-align:center;line-height:18px}
table{width:100%;border-collapse:collapse;font-size:13px;margin:8px 0}
th{background:#fafafa;font-weight:600;text-align:left;padding:8px 10px;border-bottom:2px solid #eee;position:sticky;top:42px;z-index:5}
td{padding:6px 10px;border-bottom:1px solid #f0f0f0;vertical-align:top}
tr:hover td{background:#fafafa}
.drill-section{margin-bottom:8px;border:1px solid #eee;border-radius:6px;overflow:hidden}
.drill-header{padding:10px 14px;cursor:pointer;background:#fafafa;font-weight:600;font-size:13px;list-style:none;display:flex;align-items:center;gap:8px}
.drill-header::marker,.drill-header::-webkit-details-marker{display:none}
.drill-header::before{content:'▶';font-size:10px;color:#999;transition:transform .15s}
details[open]>.drill-header::before{transform:rotate(90deg)}
.drill-body{padding:12px 14px}
.ai-box{background:#fffbe6;border:1px solid #ffe58f;border-radius:6px;padding:12px 14px;margin:8px 0}
.ai-title{font-weight:600;font-size:12px;color:#d48806;margin-bottom:4px}
.ai-body{font-size:13px;color:#555;line-height:1.6;white-space:pre-wrap}
.thread-card{border:1px solid #eee;border-radius:4px;padding:10px 12px;margin-bottom:8px;background:#fafafa}
.thread-header{margin-bottom:6px}
.thread-title{font-weight:600;font-size:13px;color:#1a0dab;text-decoration:none}
.thread-title:hover{text-decoration:underline}
.thread-meta{display:block;font-size:11px;color:#999;margin-top:2px}
.thread-body{font-size:12px;color:#555;line-height:1.5;white-space:pre-wrap;word-break:break-word;max-height:200px;overflow:hidden;position:relative}
.thread-body::after{content:'';position:absolute;bottom:0;left:0;right:0;height:40px;background:linear-gradient(transparent,#fafafa)}
.comments-section{margin-top:8px}
.comments-section summary{font-size:12px;color:#888;cursor:pointer}
.comment{padding:6px 8px;margin-top:4px;border-left:2px solid #ddd;font-size:12px}
.comment-meta{font-size:11px;color:#999;display:block;margin-bottom:2px}
.hidden{display:none!important}
.heatmap-grid{display:grid;gap:2px;font-size:11px}
.hm-cell{padding:4px 6px;text-align:center;border-radius:2px;cursor:default}
.pair-card{background:#fff;border:1px solid #eee;border-radius:6px;padding:12px;margin-bottom:8px}
@media print{body{background:#fff}.search-box{display:none}}
"""

_JS = """
document.getElementById('searchBox')?.addEventListener('input',function(e){
  var q=e.target.value.toLowerCase();
  document.querySelectorAll('.thread-card,.drill-section,.pair-card').forEach(function(el){
    var t=el.textContent.toLowerCase();
    el.classList.toggle('hidden',q&&!t.includes(q));
  });
});
"""


def _wrap_html(title: str, meta_line: str, body: str) -> str:
    now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>{_h(title)}</title>
<style>{_CSS}</style>
</head>
<body>
<h1>{_h(title)}</h1>
<div class="meta">{_h(meta_line)} &middot; Exported {now}</div>
<input type="text" id="searchBox" class="search-box" placeholder="Search threads, comments, insights..." />
{body}
<script>{_JS}</script>
</body>
</html>"""


def _save_and_respond(html: str, filename: str) -> dict:
    """Write HTML to data/exports/ and return path info."""
    filepath = EXPORT_DIR / filename
    filepath.write_text(html, encoding="utf-8")
    size_kb = filepath.stat().st_size / 1024
    return {"path": str(filepath.resolve()), "filename": filename, "size_kb": round(size_kb, 1)}


# ---- Sentiment-specific HTML wrapper (with entity tabs) ----

_TAB_CSS = """
.tab-bar{display:flex;gap:0;border-bottom:2px solid #eee;margin-bottom:16px;flex-wrap:wrap;position:sticky;top:42px;z-index:8;background:#f5f5f5;padding-top:4px}
.tab-btn{padding:8px 16px;border:none;background:none;font-size:13px;font-weight:600;color:#888;cursor:pointer;border-bottom:3px solid transparent;transition:all .15s}
.tab-btn:hover{color:#333}
.tab-btn.tab-active{color:#1890ff;border-bottom-color:#1890ff}
"""

_TAB_JS = """
document.querySelectorAll('.tab-btn').forEach(function(btn){
  btn.addEventListener('click',function(){
    document.querySelectorAll('.tab-btn').forEach(function(b){b.classList.remove('tab-active')});
    document.querySelectorAll('.tab-pane').forEach(function(p){p.style.display='none'});
    btn.classList.add('tab-active');
    var pane=document.getElementById(btn.getAttribute('data-tab'));
    if(pane) pane.style.display='block';
  });
});
"""


def _wrap_sentiment_html(title: str, meta_line: str, body: str) -> str:
    now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>{_h(title)}</title>
<style>{_CSS}
{_TAB_CSS}</style>
</head>
<body>
<h1>{_h(title)}</h1>
<div class="meta">{_h(meta_line)} &middot; Exported {now}</div>
<input type="text" id="searchBox" class="search-box" placeholder="Search threads, comments, insights..." />
{body}
<script>{_JS}
{_TAB_JS}</script>
</body>
</html>"""


# ===================================================================
#  1. Overview export
# ===================================================================

@router.get("/overview")
def export_overview(
    run_id: int = Query(...),
    project_id: int = Query(...),
    sample_n: int = Query(100, description="Number of sample threads"),
):
    """Export the Overview page as static HTML."""
    session = get_session()
    try:
        # Load all entity_sentiment rows (source of most overview data)
        es_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="entity_sentiment"
        ).filter((ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")).all()

        tt_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="topic_tagging"
        ).filter((ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")).all()

        # KPIs
        all_urls = {r.source_url for r in es_rows}
        total_threads = len(all_urls)

        # Entity counts
        entity_data = defaultdict(lambda: {"count": 0, "scores": [], "labels": defaultdict(int)})
        for row in es_rows:
            result = _safe_parse(row.result_json)
            for it in result.get("items") or []:
                ent = it.get("entity", "")
                if not ent:
                    continue
                entity_data[ent]["count"] += 1
                s = it.get("score")
                if s is not None:
                    entity_data[ent]["scores"].append(s)
                    lbl = it.get("sentiment", "neutral")
                    entity_data[ent]["labels"][lbl] += 1

        # Tag counts
        tag_counts = defaultdict(int)
        for row in tt_rows:
            result = _safe_parse(row.result_json)
            for it in result.get("items") or []:
                tag = it.get("consolidated_tag") or it.get("tag", "")
                if tag:
                    tag_counts[tag] += 1

        # Subreddit counts
        sub_counts = defaultdict(int)
        for url in all_urls:
            s = _extract_subreddit(url)
            if s:
                sub_counts[s] += 1

        # Sentiment distribution
        sent_dist = defaultdict(int)
        for row in es_rows:
            result = _safe_parse(row.result_json)
            for it in result.get("items") or []:
                sent_dist[it.get("sentiment", "neutral")] += 1

        # Build HTML
        parts = []

        # KPI row
        total_mentions = sum(e["count"] for e in entity_data.values())
        kpis = [
            ("Threads", total_threads),
            ("Total Mentions", total_mentions),
            ("Entities", len(entity_data)),
            ("Tags", len(tag_counts)),
            ("Subreddits", len(sub_counts)),
        ]
        kpi_html = "".join(f'<div class="kpi"><div class="kpi-val">{v:,}</div><div class="kpi-label">{l}</div></div>' for l, v in kpis)
        parts.append(f'<div class="kpi-row">{kpi_html}</div>')

        # Sentiment distribution
        _sent_colors = {"positive": "#52c41a", "negative": "#ff4d4f", "neutral": "#8c8c8c", "mixed": "#faad14"}
        sent_html = " ".join(
            f'<span class="badge" style="background:{_sent_colors.get(k, "#888")};color:#fff">{_h(k)}: {v:,}</span>'
            for k, v in sorted(sent_dist.items(), key=lambda x: -x[1])
        )
        parts.append(f'<div class="section"><h3>Sentiment Distribution</h3>{sent_html}</div>')

        # Top entities table
        top_ents = sorted(entity_data.items(), key=lambda x: -x[1]["count"])[:30]
        ent_rows = ""
        for ent, d in top_ents:
            avg = sum(d["scores"]) / len(d["scores"]) if d["scores"] else 0
            ent_rows += (f'<tr><td>{_h(ent)}</td><td>{d["count"]:,}</td>'
                         f'<td>{_score_badge(avg)}</td>'
                         f'<td>{_sentiment_bar(d["labels"].get("positive",0), d["labels"].get("negative",0), d["labels"].get("neutral",0), d["labels"].get("mixed",0))}</td></tr>')
        parts.append(f'<div class="section"><h3>Top Entities</h3>'
                     f'<table><tr><th>Entity</th><th>Mentions</th><th>Avg Score</th><th>Sentiment</th></tr>{ent_rows}</table></div>')

        # Top subreddits
        top_subs = sorted(sub_counts.items(), key=lambda x: -x[1])[:20]
        sub_rows = "".join(f'<tr><td>r/{_h(s)}</td><td>{c:,}</td></tr>' for s, c in top_subs)
        parts.append(f'<div class="section"><h3>Top Subreddits</h3><table><tr><th>Subreddit</th><th>Threads</th></tr>{sub_rows}</table></div>')

        # Top tags
        top_tags = sorted(tag_counts.items(), key=lambda x: -x[1])[:25]
        tag_rows = "".join(f'<tr><td>{_h(t)}</td><td>{c:,}</td></tr>' for t, c in top_tags)
        parts.append(f'<div class="section"><h3>Top Tags</h3><table><tr><th>Tag</th><th>Count</th></tr>{tag_rows}</table></div>')

        # Sample threads
        sample_urls = _sample_thread_urls(es_rows, sample_n)
        thread_data = _fetch_thread_contents(session, project_id, sample_urls)
        thread_cards = "".join(_thread_card(thread_data.get(u), u) for u in sample_urls)
        parts.append(f'<div class="section"><h2>Sample Threads ({len(sample_urls)})</h2>{thread_cards}</div>')

        html = _wrap_html(
            f"Overview — Run #{run_id}",
            f"{total_threads:,} threads &middot; {len(entity_data)} entities &middot; {len(tag_counts)} tags",
            "\n".join(parts),
        )
        return _save_and_respond(html, f"overview_run{run_id}.html")
    finally:
        session.close()


# ===================================================================
#  2. Sentiment export
# ===================================================================

@router.get("/sentiment")
def export_sentiment(
    run_id: int = Query(...),
    project_id: int = Query(...),
    entity: str = Query("", description="Single entity (legacy) or empty for all"),
    source_level: str = Query("post"),
    sample_n: int = Query(60),
):
    """Export Sentiment page: all entities in tabs — distribution, by-topic, 3 cluster methods + threads."""
    from ...db.models import Project

    session = get_session()
    try:
        level_filter = "thread" if source_level == "post" else source_level

        # --- Resolve entity list ---
        project = session.query(Project).get(project_id)
        if entity:
            entity_list = [entity]
        else:
            entity_list = []
            if project:
                target = (project.target_company or "").strip()
                if target:
                    entity_list.append(target)
                for c in (project.get_competitors() if project else []):
                    if c and c not in entity_list:
                        entity_list.append(c)
            if not entity_list:
                raise HTTPException(400, "No entities found for this project")

        target_entity = entity_list[0] if entity_list else ""

        # --- Load rows once ---
        es_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="entity_sentiment"
        ).filter((ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")).all()

        tt_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="topic_tagging"
        ).filter((ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")).all()

        # Pre-parse all topic tags per URL
        url_tags = defaultdict(set)
        for row in tt_rows:
            result = _safe_parse(row.result_json)
            for it in result.get("items") or []:
                if not isinstance(it, dict):
                    continue
                tag = it.get("consolidated_tag") or it.get("tag", "")
                if tag:
                    url_tags[row.source_url].add(tag)

        # Pre-parse all entity items per URL
        all_entity_items = defaultdict(list)  # entity → [{score, sentiment, context, source_url}]
        for row in es_rows:
            result = _safe_parse(row.result_json)
            for it in result.get("items") or []:
                if not isinstance(it, dict):
                    continue
                ent = it.get("entity", "")
                if not ent or ent not in entity_list:
                    continue
                if source_level != "all" and it.get("source_type", "") != level_filter:
                    continue
                all_entity_items[ent].append({
                    "score": it.get("score", 0) or 0,
                    "sentiment": it.get("sentiment", "neutral"),
                    "context": (it.get("context", "") or "")[:200],
                    "source_url": row.source_url,
                })

        # --- Load cluster data (all 3 methods) ---
        polarity_data = _load_meta_json(run_id, "sentiment_clusters.json") or {}
        tags_data = _load_meta_json(run_id, "sentiment_clusters_tags.json") or {}
        discovery_data = _load_meta_json(run_id, "sentiment_clusters_discovery.json") or {}

        # --- Collect all cluster-related thread URLs for batch fetch ---
        cluster_thread_urls = set()
        for ent_name in entity_list:
            # Polarity cluster URLs
            ent_pol = polarity_data.get(ent_name, {})
            for bucket_key in [f"post_low", f"post_high", f"comment_low", f"comment_high"]:
                bucket = ent_pol.get(bucket_key, {})
                for g in bucket.get("groups", []):
                    for u in g.get("source_urls", [])[:10]:
                        cluster_thread_urls.add(u)
            # Tag-based cluster URLs
            ent_tags = tags_data.get(ent_name, {})
            for g in ent_tags.get("groups", []):
                for u in g.get("source_urls", [])[:10]:
                    cluster_thread_urls.add(u)
            # Discovery cluster URLs (in quotes)
            ent_disc = discovery_data.get(ent_name, {})
            for g in ent_disc.get("groups", []):
                for q in g.get("quotes", []):
                    u = q.get("url", "")
                    if u:
                        cluster_thread_urls.add(u)

        # Also sample threads per entity
        entity_sample_urls = {}
        for ent_name in entity_list:
            ent_urls = list({it["source_url"] for it in all_entity_items.get(ent_name, [])})
            entity_sample_urls[ent_name] = random.sample(ent_urls, min(sample_n, len(ent_urls))) if ent_urls else []
            cluster_thread_urls.update(entity_sample_urls[ent_name])

        # Batch fetch all thread contents
        print(f"[sentiment export] Fetching {len(cluster_thread_urls)} thread contents...")
        all_thread_data = _fetch_thread_contents(session, project_id, list(cluster_thread_urls))

        # === Build per-entity HTML tabs ===
        tab_headers = []
        tab_bodies = []

        for ent_idx, ent_name in enumerate(entity_list):
            is_target = ent_name == target_entity
            tab_id = f"ent-{ent_idx}"
            active_cls = " tab-active" if ent_idx == 0 else ""
            star = " ★" if is_target else ""
            tab_headers.append(f'<button class="tab-btn{active_cls}" data-tab="{tab_id}">{_h(ent_name)}{star}</button>')

            entity_items = all_entity_items.get(ent_name, [])
            total = len(entity_items)
            avg_score = sum(it["score"] for it in entity_items) / total if total else 0

            # Distribution
            dist = defaultdict(int)
            for it in entity_items:
                dist[it["sentiment"]] += 1

            parts = []

            # KPIs
            kpis = [("Total Items", total), ("Avg Score", f"{avg_score:.3f}")]
            for lbl in ["positive", "negative", "neutral", "mixed"]:
                if dist[lbl]:
                    kpis.append((lbl.capitalize(), dist[lbl]))
            kpi_html = "".join(
                f'<div class="kpi"><div class="kpi-val" style="color:{_score_color(avg_score) if l=="Avg Score" else ""}">{v}</div>'
                f'<div class="kpi-label">{l}</div></div>' for l, v in kpis)
            parts.append(f'<div class="kpi-row">{kpi_html}</div>')

            # Sentiment bar
            parts.append(f'<div class="section"><h3>Sentiment Distribution</h3>'
                         f'{_sentiment_bar(dist.get("positive",0), dist.get("negative",0), dist.get("neutral",0), dist.get("mixed",0))}</div>')

            # Sentiment by topic
            url_entity_scores = defaultdict(list)
            for it in entity_items:
                url_entity_scores[it["source_url"]].append(it["score"])

            topic_sent = defaultdict(lambda: {"scores": [], "labels": defaultdict(int)})
            for url, tags in url_tags.items():
                scores = url_entity_scores.get(url, [])
                if not scores:
                    continue
                avg = sum(scores) / len(scores)
                for tag in tags:
                    topic_sent[tag]["scores"].extend(scores)
                    lbl = "positive" if avg > 0.3 else "negative" if avg < -0.3 else "neutral"
                    topic_sent[tag]["labels"][lbl] += 1

            top_topics = sorted(topic_sent.items(), key=lambda x: -len(x[1]["scores"]))[:25]
            if top_topics:
                topic_rows = ""
                for tag, d in top_topics:
                    avg_t = sum(d["scores"]) / len(d["scores"]) if d["scores"] else 0
                    cnt = len(d["scores"])
                    topic_rows += (f'<tr><td>{_h(tag)}</td><td>{cnt}</td><td>{_score_badge(avg_t)}</td>'
                                   f'<td>{_sentiment_bar(d["labels"].get("positive",0), d["labels"].get("negative",0), d["labels"].get("neutral",0))}</td></tr>')
                parts.append(f'<div class="section"><h3>Sentiment by Topic</h3>'
                             f'<table><tr><th>Topic</th><th>Mentions</th><th>Avg Score</th><th>Distribution</th></tr>{topic_rows}</table></div>')

            # =============================================
            #  CLUSTERS — all 3 methods
            # =============================================

            # --- 1) Polarity clusters ---
            ent_pol = polarity_data.get(ent_name, {})
            has_polarity = False
            level_key = source_level if source_level != "all" else "post"
            for polarity, pol_label, pol_color in [("low", "Negative", "#ff4d4f"), ("high", "Positive", "#52c41a")]:
                bucket = ent_pol.get(f"{level_key}_{polarity}", {})
                groups = bucket.get("groups", [])
                if not groups:
                    continue
                has_polarity = True
                group_items = []
                for g in groups:
                    inner = f'<div style="font-size:12px;color:#555;margin-bottom:6px">{_h(g.get("summary",""))}</div>'
                    for ctx in g.get("sample_contexts", [])[:5]:
                        inner += f'<div style="font-size:11px;color:#666;padding:2px 8px;margin-bottom:3px;border-left:3px solid {pol_color}">{_h(ctx)}</div>'
                    # Render cluster threads
                    g_urls = g.get("source_urls", [])[:10]
                    if g_urls:
                        inner += f'<details style="margin-top:8px"><summary style="font-size:11px;color:#1a0dab;cursor:pointer">View {len(g_urls)} source threads</summary>'
                        for u in g_urls:
                            inner += _thread_card(all_thread_data.get(u), u)
                        inner += '</details>'
                    header = (f'{_score_badge(g.get("avg_score"), None)} '
                              f'<span class="badge" style="background:{pol_color};color:#fff">{g.get("count",0)}</span> {_h(g.get("name",""))}')
                    group_items.append(_collapsible(header, inner))
                parts.append(f'<div class="section"><h3 style="color:{pol_color}">{"&#9660;" if polarity=="low" else "&#9650;"} {pol_label} Sentiment Clusters ({bucket.get("item_count",0)} items)</h3>'
                             f'{"".join(group_items)}</div>')

            # --- 2) Tag-based clusters ---
            ent_tags_cl = tags_data.get(ent_name, {})
            tag_groups = ent_tags_cl.get("groups", [])
            if tag_groups:
                group_items = []
                for g in tag_groups:
                    avg_g = g.get("avg_score", 0) or 0
                    gc = g.get("count", 0)
                    pc = g.get("post_count", 0)
                    cc = g.get("comment_count", 0)
                    min_s = g.get("min_score", 0)
                    max_s = g.get("max_score", 0)

                    inner = ""
                    for ctx in g.get("sample_contexts", [])[:5]:
                        pol_c = _score_color(avg_g)
                        inner += f'<div style="font-size:11px;color:#666;padding:2px 8px;margin-bottom:3px;border-left:3px solid {pol_c}">{_h(ctx)}</div>'
                    g_urls = g.get("source_urls", [])[:10]
                    if g_urls:
                        inner += f'<details style="margin-top:8px"><summary style="font-size:11px;color:#1a0dab;cursor:pointer">View {len(g_urls)} source threads</summary>'
                        for u in g_urls:
                            inner += _thread_card(all_thread_data.get(u), u)
                        inner += '</details>'

                    header = (f'{_score_badge(avg_g)} '
                              f'<span class="badge" style="background:#eee;color:#333">{gc}</span> {_h(g.get("name",""))} '
                              f'<span style="font-size:10px;color:#888">range [{min_s:+.1f}, {max_s:+.1f}] · {pc} posts · {cc} comments</span>')
                    group_items.append(_collapsible(header, inner))
                parts.append(f'<div class="section"><h3>&#128278; Tag-Based Clusters ({len(tag_groups)} groups)</h3>'
                             f'{"".join(group_items)}</div>')

            # --- 3) Discovery / Map-Refine clusters ---
            ent_disc = discovery_data.get(ent_name, {})
            disc_groups = ent_disc.get("groups", [])
            if disc_groups:
                group_items = []
                for g in disc_groups:
                    avg_g = g.get("avg_score", 0) or 0
                    gc = g.get("count", 0)
                    pol = g.get("polarity", "mixed")
                    pol_colors = {"negative": "#ff4d4f", "positive": "#52c41a", "mixed": "#faad14"}
                    pol_c = pol_colors.get(pol, "#888")
                    summary = g.get("summary", "")

                    inner = f'<div style="font-size:12px;color:#555;margin-bottom:6px">{_h(summary)}</div>'
                    for q in g.get("quotes", [])[:5]:
                        q_text = q.get("text", "") if isinstance(q, dict) else str(q)
                        q_url = q.get("url", "") if isinstance(q, dict) else ""
                        inner += f'<div style="font-size:11px;color:#666;padding:2px 8px;margin-bottom:3px;border-left:3px solid {pol_c}">'
                        inner += f'&ldquo;{_h(q_text)}&rdquo;'
                        if q_url:
                            inner += f' <a href="{_h(q_url)}" target="_blank" style="font-size:10px;color:#1a0dab">[source]</a>'
                            td = all_thread_data.get(q_url)
                            if td:
                                inner += _thread_card(td, q_url)
                        inner += '</div>'

                    header = (f'{_score_badge(avg_g)} '
                              f'<span class="badge" style="background:{pol_c};color:#fff">{pol} · {gc}</span> {_h(g.get("name",""))}')
                    group_items.append(_collapsible(header, inner))
                item_count = ent_disc.get("item_count", sum(g.get("count", 0) for g in disc_groups))
                parts.append(f'<div class="section"><h3>&#128270; Discovery Clusters ({item_count} items, {len(disc_groups)} groups)</h3>'
                             f'{"".join(group_items)}</div>')

            # --- Sample threads ---
            s_urls = entity_sample_urls.get(ent_name, [])
            if s_urls:
                thread_cards = "".join(_thread_card(all_thread_data.get(u), u) for u in s_urls)
                parts.append(f'<div class="section"><h2>Sample Threads ({len(s_urls)})</h2>{thread_cards}</div>')

            display = "block" if ent_idx == 0 else "none"
            tab_bodies.append(f'<div class="tab-pane" id="{tab_id}" style="display:{display}">{"".join(parts)}</div>')

        # === Assemble tabbed HTML ===
        tab_bar = f'<div class="tab-bar">{"".join(tab_headers)}</div>'
        tab_content = "\n".join(tab_bodies)

        overall_total = sum(len(v) for v in all_entity_items.values())
        body = f'{tab_bar}\n{tab_content}'

        html = _wrap_sentiment_html(
            f"Sentiment & Rating — Run #{run_id}",
            f"{overall_total:,} items &middot; {len(entity_list)} entities &middot; {source_level}-level",
            body,
        )
        return _save_and_respond(html, f"sentiment_all_run{run_id}.html")
    finally:
        session.close()


# ===================================================================
#  3. HeatMap export
# ===================================================================

_HEATMAP_CSS = """
.hm-wrapper{overflow-x:auto;overflow-y:auto;max-width:100%;max-height:85vh;-webkit-overflow-scrolling:touch;position:relative}
.hm-table{border-collapse:separate;border-spacing:0;font-size:12px}
.hm-table th,.hm-table td{border:1px solid #e8e8e8;text-align:center;padding:3px 4px}
.hm-table thead th{position:sticky;top:0;z-index:3;background:#fff}
.hm-table th{position:static}
.hm-col-header{vertical-align:bottom;padding:6px 2px!important;width:42px;min-width:42px}
.hm-col-label{writing-mode:vertical-lr;text-orientation:mixed;font-size:11px;font-weight:600;white-space:nowrap;letter-spacing:1px;display:flex;align-items:center;justify-content:center;width:100%;margin:0 auto}
.hm-col-header.hm-target{background:#fffbe6}
.hm-topic-header{min-width:30px;width:30px;background:#fff}
.hm-row-label{font-weight:600;white-space:nowrap;text-align:left!important;padding-left:8px!important;padding-right:8px!important;position:sticky;left:0;background:#fff;z-index:2;font-size:11px}
.hm-cell{min-width:42px;padding:2px 3px!important;font-size:11px;line-height:1.2}
.hm-clickable{cursor:pointer;transition:outline .1s}
.hm-clickable:hover{outline:2px solid #d4a843;outline-offset:-2px}
.hm-selected{outline:3px solid #d4a843!important;outline-offset:-3px}
.hm-n{display:block;font-size:8px;color:#999;line-height:1}
#cellDetailArea{scroll-margin-top:60px}
"""

_HEATMAP_JS = """
document.getElementById('searchBox')?.addEventListener('input',function(e){
  var q=e.target.value.toLowerCase();
  document.querySelectorAll('.thread-card,.drill-section,.pair-card').forEach(function(el){
    var t=el.textContent.toLowerCase();
    el.classList.toggle('hidden',q&&!t.includes(q));
  });
});

// Heatmap cell click
document.querySelectorAll('.hm-clickable').forEach(function(td){
  td.addEventListener('click',function(){
    // Deselect previous
    document.querySelectorAll('.hm-selected').forEach(function(el){el.classList.remove('hm-selected')});
    td.classList.add('hm-selected');
    var cellId = td.getAttribute('data-cell');
    var src = document.getElementById('detail-'+cellId);
    var area = document.getElementById('cellDetailArea');
    var content = document.getElementById('cellDetailContent');
    if(src){
      content.innerHTML = src.innerHTML;
      area.style.display = 'block';
      area.scrollIntoView({behavior:'smooth',block:'start'});
    }
  });
});
"""


def _wrap_heatmap_html(title: str, meta_line: str, body: str) -> str:
    now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>{_h(title)}</title>
<style>{_CSS}
{_HEATMAP_CSS}</style>
</head>
<body>
<h1>{_h(title)}</h1>
<div class="meta">{_h(meta_line)} &middot; Exported {now}</div>
<input type="text" id="searchBox" class="search-box" placeholder="Search threads, comments, insights..." />
{body}
<script>{_HEATMAP_JS}</script>
</body>
</html>"""


@router.get("/heatmap")
def export_heatmap(
    run_id: int = Query(...),
    project_id: int = Query(...),
    x_mode: str = Query("consolidated_tags"),
    metric: str = Query("avg_score"),
    source_level: str = Query("all"),
    entities: str = Query(""),
    sample_n: int = Query(100),
):
    """Export HeatMap: clickable entity×topic matrix + AI cell insights + cell-specific threads."""
    from .analysis import _load_heatmap_cell_cache, _heatmap_cell_key, _safe_parse_result

    session = get_session()
    try:
        from ...db.models import Project, Keyword
        run = session.query(AnalysisRun).get(run_id)
        if not run:
            raise HTTPException(404, "Run not found")
        project = session.query(Project).get(run.project_id)

        # Build entity list
        entity_filter = [e.strip() for e in entities.split(",") if e.strip()] if entities else []
        entity_list = []
        target_entity = ""
        if project:
            target_entity = (project.target_company or "").strip()
            if target_entity:
                entity_list.append(target_entity)
            for c in (project.get_competitors() if project else []):
                if c and c not in entity_list:
                    entity_list.append(c)
        if entity_filter:
            entity_list = [e for e in entity_list if e in entity_filter] or entity_filter

        level_filter = "thread" if source_level == "post" else source_level

        # ---- Step 1: entity sentiment url → entity → [scores] ----
        es_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="entity_sentiment"
        ).filter((ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")).all()

        url_entity = defaultdict(lambda: defaultdict(list))
        for row in es_rows:
            result = _safe_parse_result(row.result_json)
            if not result:
                continue
            for it in result.get("items") or []:
                ent = it.get("entity", "")
                if ent not in entity_list:
                    continue
                st = it.get("source_type", "")
                if source_level != "all" and st != level_filter:
                    continue
                score = it.get("score")
                if score is not None:
                    url_entity[row.source_url][ent].append(score)

        # ---- Step 2: topic labels per URL ----
        use_consolidated = x_mode == "consolidated_tags"
        url_labels = defaultdict(set)
        if x_mode in ("consolidated_tags", "topics"):
            tt_rows = session.query(ThreadAnalysisResult).filter_by(
                analysis_run_id=run_id, analysis_type="topic_tagging"
            ).filter((ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")).all()
            for row in tt_rows:
                result = _safe_parse_result(row.result_json)
                if not result:
                    continue
                for it in result.get("items") or []:
                    tag = (it.get("consolidated_tag") if use_consolidated else None) or it.get("tag", "")
                    if tag:
                        url_labels[row.source_url].add(tag)
                for fc in result.get("flagged_comments") or []:
                    topics = (fc.get("consolidated_topics") if use_consolidated else None) or fc.get("topics") or []
                    for t in topics:
                        url_labels[row.source_url].add(t)
        else:
            is_phrase = x_mode == "phrases"
            all_urls = set(url_entity.keys())
            if all_urls:
                rp_rows = session.query(RawPost.id, RawPost.source_url).filter(
                    RawPost.source_url.in_(list(all_urls))).all()
                pid_to_url = {pid: surl for pid, surl in rp_rows}
                all_pids = set(pid_to_url.keys())
                if all_pids:
                    if is_phrase:
                        kw_rows = session.query(Keyword.raw_post_id, Keyword.phrase).filter(
                            Keyword.is_phrase == True, Keyword.phrase != "",
                            Keyword.raw_post_id.in_(list(all_pids)), Keyword.tfidf_score > 0).all()
                        for pid, phrase in kw_rows:
                            surl = pid_to_url.get(pid)
                            if surl:
                                url_labels[surl].add(phrase)
                    else:
                        kw_rows = session.query(Keyword.raw_post_id, Keyword.word).filter(
                            Keyword.is_phrase == False, Keyword.word != "",
                            Keyword.raw_post_id.in_(list(all_pids)), Keyword.tfidf_score > 0).all()
                        for pid, word in kw_rows:
                            surl = pid_to_url.get(pid)
                            if surl:
                                url_labels[surl].add(word)

        # ---- Step 3: aggregate cells + track URLs per cell ----
        cell_scores = defaultdict(lambda: defaultdict(list))   # label → entity → [scores]
        cell_urls = defaultdict(lambda: defaultdict(set))      # label → entity → {urls}
        label_counts = defaultdict(int)
        for url, ent_data in url_entity.items():
            labels = url_labels.get(url, set())
            if not labels:
                continue
            for label in labels:
                label_counts[label] += 1
                for ent, scores in ent_data.items():
                    cell_scores[label][ent].extend(scores)
                    cell_urls[label][ent].add(url)

        top_labels = sorted(label_counts.keys(), key=lambda l: -label_counts[l])[:30]

        # Build matrix values
        matrix_vals = {}  # (entity_idx, label_idx) → value
        for ei, ent in enumerate(entity_list):
            for li, label in enumerate(top_labels):
                scores = cell_scores[label].get(ent, [])
                if not scores:
                    matrix_vals[(ei, li)] = None
                    continue
                if metric == "avg_score":
                    matrix_vals[(ei, li)] = round(sum(scores) / len(scores), 2)
                elif metric == "count":
                    matrix_vals[(ei, li)] = len(scores)
                elif metric == "net_sentiment":
                    pos = sum(1 for s in scores if s > 0)
                    neg = sum(1 for s in scores if s < 0)
                    matrix_vals[(ei, li)] = round((pos - neg) / len(scores), 2)
                else:
                    matrix_vals[(ei, li)] = len(scores)

        # ---- Load AI insights ----
        insights = _load_heatmap_cell_cache(run_id)

        # ---- Fetch thread contents for target entity cells (up to sample_n per cell) ----
        target_cell_threads = {}   # "entity|||topic" → [thread cards html]
        if target_entity:
            print(f"Fetching thread content for {len(top_labels)} target entity cells...")
            for li, label in enumerate(top_labels):
                urls = list(cell_urls[label].get(target_entity, set()))
                if not urls:
                    continue
                sample = random.sample(urls, min(sample_n, len(urls)))
                td = _fetch_thread_contents(session, project_id, sample)
                cards = "".join(_thread_card(td.get(u), u) for u in sample if td.get(u))
                key = _heatmap_cell_key(target_entity, label)
                target_cell_threads[key] = cards
                print(f"  [{li+1}/{len(top_labels)}] {label}: {len(sample)} threads")

        # ---- Build insight HTML blocks per cell (hidden, revealed by JS) ----
        cell_detail_blocks = []
        for ei, ent in enumerate(entity_list):
            for li, label in enumerate(top_labels):
                key = _heatmap_cell_key(ent, label)
                cell_id = f"cell-{ei}-{li}"
                ins = insights.get(key, {})
                block = f'<div id="detail-{cell_id}" class="cell-detail" style="display:none">'
                block += f'<h3>{_h(ent)} &times; {_h(label)}</h3>'
                # Stats
                n_urls = len(cell_urls[label].get(ent, set()))
                scores = cell_scores[label].get(ent, [])
                pos = sum(1 for s in scores if s > 0)
                neg = sum(1 for s in scores if s < 0)
                neu = len(scores) - pos - neg
                val = matrix_vals.get((ei, li))
                block += f'<div style="margin-bottom:8px">'
                block += f'{_score_badge(val, "Score")} '
                block += f'<span class="badge" style="background:#eee;color:#333">{n_urls} threads, {len(scores)} mentions</span> '
                block += _sentiment_bar(pos, neg, neu)
                block += '</div>'
                # AI insight
                if ins.get("positive_drivers"):
                    block += _ai_box("Positive Drivers", ins["positive_drivers"])
                if ins.get("negative_drivers"):
                    block += _ai_box("Negative Drivers", ins["negative_drivers"])
                if ins.get("pattern"):
                    block += _ai_box("Pattern", ins["pattern"])
                if ins.get("key_quotes"):
                    quotes = ins["key_quotes"] if isinstance(ins["key_quotes"], list) else [ins["key_quotes"]]
                    block += '<div style="margin-top:6px"><h4>Key Quotes</h4>' + "".join(
                        f'<div style="font-size:11px;color:#666;padding:2px 8px;margin-bottom:3px;border-left:2px solid #d48806">{_h(q)}</div>'
                        for q in quotes[:10]
                    ) + '</div>'
                elif not ins:
                    block += '<div class="ai-box"><div class="ai-title">No AI insight</div><div class="ai-body">Run "Generate AI" on the Heat Map page to create insights for this cell.</div></div>'
                # Thread cards (only for target entity)
                tcards = target_cell_threads.get(key, "")
                if tcards:
                    block += f'<h4 style="margin-top:12px">Sample Threads</h4>{tcards}'
                block += '</div>'
                cell_detail_blocks.append(block)

        # ---- Build heatmap table HTML (TRANSPOSED: rows=topics, cols=entities) ----
        # Column headers: entity names written vertically
        header = '<tr><th class="hm-topic-header"></th>'
        for ei, ent in enumerate(entity_list):
            is_target = ent == target_entity
            target_cls = " hm-target" if is_target else ""
            star = " &#9733;" if is_target else ""
            header += f'<th class="hm-col-header{target_cls}"><div class="hm-col-label">{_h(ent)}{star}</div></th>'
        header += '</tr>'

        rows_html = ""
        for li, label in enumerate(top_labels):
            rows_html += '<tr>'
            rows_html += f'<td class="hm-row-label">{_h(label)}</td>'
            for ei, ent in enumerate(entity_list):
                val = matrix_vals.get((ei, li))
                cell_id = f"cell-{ei}-{li}"
                n_scores = len(cell_scores[label].get(ent, []))
                n_label = f'<span class="hm-n">({n_scores})</span>' if n_scores else ''
                if val is None or val == 0:
                    rows_html += f'<td class="hm-cell hm-clickable" data-cell="{cell_id}" style="background:#f5f5f5">—</td>'
                else:
                    if metric == "avg_score":
                        color = _score_color(val)
                        intensity = min(abs(val) / 0.8, 1)
                        r, g, b = int(color[1:3], 16), int(color[3:5], 16), int(color[5:7], 16)
                        bg = f"rgba({r},{g},{b},{intensity * 0.35 + 0.08})"
                        rows_html += f'<td class="hm-cell hm-clickable" data-cell="{cell_id}" style="background:{bg}">{val:+.2f}{n_label}</td>'
                    else:
                        rows_html += f'<td class="hm-cell hm-clickable" data-cell="{cell_id}">{val}{n_label}</td>'
            rows_html += '</tr>'

        parts = []
        parts.append(f'<div class="section">'
                     f'<h3>Heatmap — {_h(metric)} ({_h(x_mode)})</h3>'
                     f'<p style="font-size:11px;color:#888;margin-bottom:8px">Click a cell to see AI insights and sample threads below.</p>'
                     f'<div class="hm-wrapper"><table class="hm-table"><thead>{header}</thead><tbody>{rows_html}</tbody></table></div>'
                     f'</div>')

        # Cell detail area
        parts.append('<div id="cellDetailArea" class="section" style="display:none;border:2px solid #d4a843">'
                     '<div id="cellDetailContent"></div>'
                     '</div>')
        parts.append('<div style="display:none">' + "\n".join(cell_detail_blocks) + '</div>')

        html = _wrap_heatmap_html(
            f"Heat Map — Run #{run_id}",
            f"{_h(x_mode)} &middot; {_h(metric)} &middot; {_h(source_level)}-level &middot; {len(entity_list)} entities &times; {len(top_labels)} topics",
            "\n".join(parts),
        )
        return _save_and_respond(html, f"heatmap_run{run_id}.html")
    finally:
        session.close()


# ===================================================================
#  4. Entity Co-Mention export
# ===================================================================

def _comention_heat_color(val, max_off_diag):
    """Red-gradient heat color for co-mention counts."""
    if not val or not max_off_diag:
        return "#fff"
    t = min(val / max_off_diag, 1)
    if t < 0.15:
        return "#fff5f5"
    if t < 0.3:
        return "#fde8e8"
    if t < 0.5:
        return "#f5b7b7"
    if t < 0.7:
        return "#e88080"
    return "#d43d3d"


def _comention_heat_label(val, max_off_diag):
    """H/M/L label matching the frontend logic."""
    if not val:
        return "L"
    t = val / max_off_diag if max_off_diag else 0
    if t < 0.25:
        return "L"
    if t < 0.6:
        return "M"
    return "H"


def _comention_pair_key(ea, eb):
    """Canonical key for an entity pair (sorted alphabetically)."""
    return tuple(sorted([ea, eb]))


@router.get("/comention")
def export_comention(
    run_id: int = Query(...),
    project_id: int = Query(...),
    level: str = Query("post"),
    min_diagonal: int = Query(5),
    sample_n: int = Query(100),
):
    """Export Co-Mention: clickable heatmap of H/M/L + AI pair comparisons + drill-down threads."""
    from .analysis import pipeline_comention_matrix, pipeline_comention_detail

    session = get_session()
    try:
        # ---- Step 1: Get matrix ----
        mat = pipeline_comention_matrix(run_id=run_id, level=level, subreddits=None, topics=None)
        ent_list = mat.get("entities", [])
        matrix = mat.get("matrix", [])
        total_threads = mat.get("total_threads", 0)

        # ---- Step 2: Filter entities by diagonal >= min_diagonal ----
        keep_idx = [i for i, e in enumerate(ent_list) if matrix[i][i] >= min_diagonal] if ent_list and matrix else []
        filtered_ents = [ent_list[i] for i in keep_idx]
        filtered_matrix = [[matrix[i][j] for j in keep_idx] for i in keep_idx]
        n_ent = len(filtered_ents)

        print(f"[CoMention export] {len(ent_list)} entities → {n_ent} after diagonal >= {min_diagonal} filter")

        if not filtered_ents or not filtered_matrix:
            html = _wrap_html(
                f"Entity Co-Mention — Run #{run_id}",
                f"No entities with diagonal >= {min_diagonal}",
                '<div class="section"><p>No entities met the minimum mention threshold.</p></div>',
            )
            return _save_and_respond(html, f"comention_run{run_id}.html")

        # ---- Step 3: Compute max off-diagonal ----
        max_off_diag = 1
        for i in range(n_ent):
            for j in range(n_ent):
                if i != j and filtered_matrix[i][j] > max_off_diag:
                    max_off_diag = filtered_matrix[i][j]

        # ---- Step 4: Load AI pair comparisons (indexed by pair key) ----
        pair_data = _load_meta_json(run_id, "comention_pairs.json")
        ai_pairs = {}  # (ea_sorted, eb_sorted) → pair dict
        if pair_data and isinstance(pair_data, list):
            for p in pair_data:
                ea = p.get("entity_a", "")
                eb = p.get("entity_b", "")
                if ea and eb:
                    ai_pairs[_comention_pair_key(ea, eb)] = p

        # ---- Step 5: Fetch thread content for target entity pairs ----
        # Identify target from project
        from ...db.models import Project
        run = session.query(AnalysisRun).get(run_id)
        target_entity = ""
        if run:
            project = session.query(Project).get(run.project_id)
            if project:
                target_entity = (project.target_company or "").strip()

        # For each pair involving the target entity, fetch sample threads
        pair_threads = {}  # "ea|||eb" → thread cards HTML
        if target_entity and target_entity in filtered_ents:
            print(f"[CoMention export] Fetching threads for {target_entity} pairs...")
            for j, other_ent in enumerate(filtered_ents):
                if other_ent == target_entity:
                    continue
                i = filtered_ents.index(target_entity)
                val = filtered_matrix[i][j]
                if val <= 0:
                    continue
                try:
                    detail = pipeline_comention_detail(
                        run_id=run_id, entity_a=target_entity, entity_b=other_ent, level=level,
                        subreddits=None, topics=None,
                    )
                    threads = detail.get("threads", [])
                    urls = [t.get("source_url") for t in threads if t.get("source_url")]
                    sample = random.sample(urls, min(sample_n, len(urls))) if urls else []
                    if sample:
                        td = _fetch_thread_contents(session, project_id, sample)
                        cards = "".join(_thread_card(td.get(u), u) for u in sample if td.get(u))
                        key = f"{target_entity}|||{other_ent}"
                        pair_threads[key] = cards
                        print(f"  {other_ent}: {len(sample)} threads")
                except Exception as exc:
                    print(f"  {other_ent}: error - {exc}")

        # ---- Step 6: Build hidden detail blocks per cell ----
        cell_detail_blocks = []
        for i in range(n_ent):
            for j in range(n_ent):
                if i == j:
                    continue  # skip diagonal
                ea = filtered_ents[i]
                eb = filtered_ents[j]
                val = filtered_matrix[i][j]
                cell_id = f"cell-{i}-{j}"

                block = f'<div id="detail-{cell_id}" class="cell-detail" style="display:none">'
                block += f'<h3>{_h(ea)} &harr; {_h(eb)}</h3>'

                # Stats
                label = _comention_heat_label(val, max_off_diag)
                block += f'<div style="margin-bottom:8px">'
                block += f'<span class="badge" style="background:#d4a843;color:#fff">{label}</span> '
                block += f'<span class="badge" style="background:#eee;color:#333">{val} co-mentions</span> '

                # AI pair data
                pk = _comention_pair_key(ea, eb)
                ai = ai_pairs.get(pk, {})
                if ai:
                    if ai.get("a_avg_score") is not None:
                        a_name = ai.get("entity_a", ea)
                        b_name = ai.get("entity_b", eb)
                        block += f'{_score_badge(ai.get("a_avg_score"), a_name)} '
                        block += f'{_score_badge(ai.get("b_avg_score"), b_name)} '
                block += '</div>'

                if ai.get("comparison"):
                    block += _ai_box("AI Comparison", ai["comparison"])
                if ai.get("key_themes"):
                    themes = ai["key_themes"] if isinstance(ai["key_themes"], list) else [ai["key_themes"]]
                    block += '<div style="margin-top:6px"><h4>Key Themes</h4>' + "".join(
                        f'<span class="badge" style="background:#f0f0f0;color:#333">{_h(t)}</span> '
                        for t in themes
                    ) + '</div>'
                if ai.get("sentiment_winner"):
                    block += f'<div style="margin-top:6px;font-size:12px;color:#555">Sentiment advantage: <b>{_h(ai["sentiment_winner"])}</b></div>'

                if not ai:
                    block += '<div class="ai-box"><div class="ai-title">No AI insight</div><div class="ai-body">Run "Generate AI" on the Co-Mention page to create pair comparisons.</div></div>'

                # Thread cards (for target entity pairs)
                tkey1 = f"{ea}|||{eb}"
                tkey2 = f"{eb}|||{ea}"
                tcards = pair_threads.get(tkey1, "") or pair_threads.get(tkey2, "")
                if tcards:
                    block += f'<h4 style="margin-top:12px">Sample Threads ({_h(ea)} &amp; {_h(eb)})</h4>{tcards}'

                block += '</div>'
                cell_detail_blocks.append(block)

        # ---- Step 7: Build heatmap table (entities × entities, H/M/L labels) ----
        # Column headers: entity names vertically
        header = '<tr><th class="hm-topic-header"></th>'
        for ei, ent in enumerate(filtered_ents):
            is_target = ent == target_entity
            target_cls = " hm-target" if is_target else ""
            star = " &#9733;" if is_target else ""
            header += f'<th class="hm-col-header{target_cls}"><div class="hm-col-label">{_h(ent)}{star}</div></th>'
        header += '</tr>'

        rows_html = ""
        for i, row_ent in enumerate(filtered_ents):
            is_target_row = row_ent == target_entity
            rows_html += '<tr>'
            lbl_style = ' style="color:#d43d3d"' if is_target_row else ''
            rows_html += f'<td class="hm-row-label"{lbl_style}>{_h(row_ent)}</td>'
            for j, col_ent in enumerate(filtered_ents):
                val = filtered_matrix[i][j]
                if i == j:
                    # Diagonal: show raw count (total mentions)
                    rows_html += f'<td class="hm-cell" style="background:#f0f0f0;color:#999;font-weight:600">{val}</td>'
                elif val > 0:
                    cell_id = f"cell-{i}-{j}"
                    bg = _comention_heat_color(val, max_off_diag)
                    label = _comention_heat_label(val, max_off_diag)
                    text_color = "#fff" if val / max_off_diag > 0.5 else "#333"
                    rows_html += (f'<td class="hm-cell hm-clickable" data-cell="{cell_id}" '
                                  f'style="background:{bg};color:{text_color};font-weight:600" '
                                  f'title="{_h(row_ent)} + {_h(col_ent)}: {val} co-mentions">'
                                  f'{label} <span class="hm-n">({val})</span></td>')
                else:
                    rows_html += '<td class="hm-cell" style="background:#fafafa;color:#ccc">—</td>'
            rows_html += '</tr>'

        parts = []
        parts.append(f'<div class="section">'
                     f'<h3>Co-Mention Matrix — {_h(level)}-level ({total_threads} threads, {n_ent} entities with &ge;{min_diagonal} mentions)</h3>'
                     f'<p style="font-size:11px;color:#888;margin-bottom:8px">Click a cell to see AI pair comparison and sample threads below. Diagonal = total entity mentions.</p>'
                     f'<div class="hm-wrapper"><table class="hm-table"><thead>{header}</thead><tbody>{rows_html}</tbody></table></div>'
                     f'</div>')

        # Cell detail area
        parts.append('<div id="cellDetailArea" class="section" style="display:none;border:2px solid #d4a843">'
                     '<div id="cellDetailContent"></div>'
                     '</div>')
        parts.append('<div style="display:none">' + "\n".join(cell_detail_blocks) + '</div>')

        # AI pair comparisons (collapsible list below the heatmap)
        if ai_pairs:
            # Sort by co_mention_count desc
            sorted_pairs = sorted(ai_pairs.values(), key=lambda x: -x.get("co_mention_count", 0))
            # Only include pairs for filtered entities
            filtered_set = set(filtered_ents)
            pair_items = []
            for p in sorted_pairs:
                ea = p.get("entity_a", "")
                eb = p.get("entity_b", "")
                if ea not in filtered_set or eb not in filtered_set:
                    continue
                cnt = p.get("co_mention_count", 0)
                h_html = (f'{_h(ea)} &harr; {_h(eb)} '
                          f'<span class="badge" style="background:#eee;color:#333">{cnt} co-mentions</span> '
                          f'{_score_badge(p.get("a_avg_score"), ea)} {_score_badge(p.get("b_avg_score"), eb)}')
                body = ""
                if p.get("comparison"):
                    body += _ai_box("AI Comparison", p["comparison"])
                if p.get("key_themes"):
                    themes = p["key_themes"] if isinstance(p["key_themes"], list) else [p["key_themes"]]
                    body += '<div style="margin-top:6px"><h4>Key Themes</h4>' + "".join(
                        f'<span class="badge" style="background:#f0f0f0;color:#333">{_h(t)}</span> '
                        for t in themes
                    ) + '</div>'
                if p.get("sentiment_winner"):
                    body += f'<div style="margin-top:6px;font-size:12px;color:#555">Sentiment advantage: <b>{_h(p["sentiment_winner"])}</b></div>'
                pair_items.append(_collapsible(h_html, body))
            if pair_items:
                parts.append(f'<div class="section"><h3>AI Pair Comparisons ({len(pair_items)})</h3>{"".join(pair_items)}</div>')

        html = _wrap_heatmap_html(
            f"Entity Co-Mention — Run #{run_id}",
            f"{_h(level)}-level &middot; {n_ent} entities (diagonal &ge; {min_diagonal}) &middot; {total_threads} threads",
            "\n".join(parts),
        )
        return _save_and_respond(html, f"comention_run{run_id}.html")
    finally:
        session.close()


# ===================================================================
#  5. Dimensions export
# ===================================================================

@router.get("/dimensions")
def export_dimensions(
    run_id: int = Query(...),
    project_id: int = Query(...),
    sample_n: int = Query(100),
):
    """Export Dimensions: clickable dim×entity heatmap + AI cell insights + target entity threads."""
    from .analysis import dimension_summary, dimension_threads

    session = get_session()
    try:
        # ---- Step 1: Get dimension summary ----
        dim_data = dimension_summary(
            run_id=run_id, project_id=project_id, subreddits=None, topics=None,
        )
        entities = dim_data.get("entities", [])
        dimensions = dim_data.get("dimensions", [])
        target_company = dim_data.get("target_company", "")
        total_threads = dim_data.get("total_threads", 0)

        if not entities or not dimensions:
            html = _wrap_html(
                f"Dimensions — Run #{run_id}",
                "No dimension data available",
                '<div class="section"><p>No dimension×entity data found for this run.</p></div>',
            )
            return _save_and_respond(html, f"dimensions_run{run_id}.html")

        # ---- Step 2: Load AI cell insights (indexed by dim|||entity) ----
        dim_cells_raw = _load_meta_json(run_id, "dimension_cells.json") or []
        ai_cells = {}  # "dim|||entity" → cell dict
        for cell in dim_cells_raw:
            key = f'{cell.get("dimension", "")}|||{cell.get("entity", "")}'
            ai_cells[key] = cell

        # ---- Step 3: Fetch thread content for target entity cells ----
        target_cell_threads = {}  # "dim_name" → thread cards HTML
        if target_company and target_company in entities:
            print(f"[Dimensions export] Fetching threads for {target_company} across {len(dimensions)} dimensions...")
            for di, dim in enumerate(dimensions):
                dim_name = dim.get("name", "")
                ent_data = dim.get("entities", {}).get(target_company)
                if not ent_data or ent_data.get("count", 0) == 0:
                    continue
                try:
                    detail = dimension_threads(
                        run_id=run_id, dimension=dim_name, entity=target_company,
                        limit=sample_n, offset=0,
                    )
                    items = detail.get("items", [])
                    urls = [it.get("source_url") for it in items if it.get("source_url")]
                    if urls:
                        td = _fetch_thread_contents(session, project_id, urls)
                        cards = "".join(_thread_card(td.get(u), u) for u in urls if td.get(u))
                        target_cell_threads[dim_name] = cards
                        print(f"  [{di+1}/{len(dimensions)}] {dim_name}: {len(urls)} threads")
                except Exception as exc:
                    print(f"  [{di+1}/{len(dimensions)}] {dim_name}: error - {exc}")

        # ---- Step 4: Build hidden detail blocks per cell ----
        cell_detail_blocks = []
        for di, dim in enumerate(dimensions):
            dim_name = dim.get("name", "")
            dim_entities = dim.get("entities", {})
            for ei, ent in enumerate(entities):
                cell_id = f"cell-{di}-{ei}"
                ed = dim_entities.get(ent, {})

                block = f'<div id="detail-{cell_id}" class="cell-detail" style="display:none">'
                block += f'<h3>{_h(dim_name)} &times; {_h(ent)}</h3>'

                # Stats
                avg = ed.get("avg", 0)
                cnt = ed.get("count", 0)
                pct_pos = ed.get("pct_positive", 0)
                pct_neg = ed.get("pct_negative", 0)
                pct_neu = ed.get("pct_neutral", 0)
                pos_n = round(cnt * pct_pos / 100) if cnt else 0
                neg_n = round(cnt * pct_neg / 100) if cnt else 0
                neu_n = cnt - pos_n - neg_n

                block += f'<div style="margin-bottom:8px">'
                block += f'{_score_badge(avg, "Avg Score")} '
                block += f'<span class="badge" style="background:#eee;color:#333">{cnt} mentions</span> '
                block += _sentiment_bar(pos_n, neg_n, neu_n)
                block += '</div>'

                # AI cell insight
                ai_key = f'{dim_name}|||{ent}'
                ai = ai_cells.get(ai_key, {})
                if ai.get("positive_drivers"):
                    block += _ai_box("Positive Drivers", ai["positive_drivers"])
                if ai.get("negative_drivers"):
                    block += _ai_box("Negative Drivers", ai["negative_drivers"])
                if ai.get("pattern"):
                    block += _ai_box("Pattern", ai["pattern"])
                if not ai:
                    block += '<div class="ai-box"><div class="ai-title">No AI insight</div><div class="ai-body">Run "Generate AI" on the Dimensions page to create cell insights.</div></div>'

                # Thread cards (only for target entity)
                if ent == target_company:
                    tcards = target_cell_threads.get(dim_name, "")
                    if tcards:
                        block += f'<h4 style="margin-top:12px">Sample Threads</h4>{tcards}'

                block += '</div>'
                cell_detail_blocks.append(block)

        # ---- Step 5: Build heatmap table (rows=dimensions, cols=entities) ----
        header = '<tr><th class="hm-topic-header"></th>'
        for ei, ent in enumerate(entities):
            is_target = ent == target_company
            target_cls = " hm-target" if is_target else ""
            star = " &#9733;" if is_target else ""
            header += f'<th class="hm-col-header{target_cls}"><div class="hm-col-label">{_h(ent)}{star}</div></th>'
        header += '</tr>'

        rows_html = ""
        for di, dim in enumerate(dimensions):
            dim_name = dim.get("name", "")
            dim_entities = dim.get("entities", {})
            rows_html += '<tr>'
            rows_html += f'<td class="hm-row-label">{_h(dim_name)}</td>'
            for ei, ent in enumerate(entities):
                ed = dim_entities.get(ent, {})
                cell_id = f"cell-{di}-{ei}"
                avg = ed.get("avg")
                cnt = ed.get("count", 0)
                if avg is None or cnt == 0:
                    rows_html += f'<td class="hm-cell hm-clickable" data-cell="{cell_id}" style="background:#f5f5f5">—</td>'
                else:
                    color = _score_color(avg)
                    intensity = min(abs(avg) / 0.8, 1)
                    r, g, b = int(color[1:3], 16), int(color[3:5], 16), int(color[5:7], 16)
                    bg = f"rgba({r},{g},{b},{intensity * 0.35 + 0.08})"
                    n_label = f'<span class="hm-n">({cnt})</span>'
                    rows_html += (f'<td class="hm-cell hm-clickable" data-cell="{cell_id}" style="background:{bg}" '
                                  f'title="{_h(ent)}: {avg:+.2f} ({cnt} mentions)">'
                                  f'{avg:+.2f}{n_label}</td>')
            rows_html += '</tr>'

        parts = []
        parts.append(f'<div class="section">'
                     f'<h3>Dimension × Entity Heatmap ({len(dimensions)} dims × {len(entities)} entities)</h3>'
                     f'<p style="font-size:11px;color:#888;margin-bottom:8px">Click a cell to see AI insights and sample threads below.</p>'
                     f'<div class="hm-wrapper"><table class="hm-table"><thead>{header}</thead><tbody>{rows_html}</tbody></table></div>'
                     f'</div>')

        # Cell detail area
        parts.append('<div id="cellDetailArea" class="section" style="display:none;border:2px solid #d4a843">'
                     '<div id="cellDetailContent"></div>'
                     '</div>')
        parts.append('<div style="display:none">' + "\n".join(cell_detail_blocks) + '</div>')

        # AI cell insights (collapsible list below)
        if ai_cells:
            # Only include cells for entities in the export
            ent_set = set(entities)
            dim_set = {d.get("name", "") for d in dimensions}
            cell_items = []
            for cell in sorted(dim_cells_raw, key=lambda c: (c.get("dimension", ""), c.get("entity", ""))):
                dim_nm = cell.get("dimension", "")
                ent_nm = cell.get("entity", "")
                if dim_nm not in dim_set or ent_nm not in ent_set:
                    continue
                n = cell.get("n", 0)
                h_html = (f'{_h(dim_nm)} &times; {_h(ent_nm)} '
                          f'<span class="badge" style="background:#eee;color:#333">{n} items</span>')
                body = ""
                if cell.get("positive_drivers"):
                    body += _ai_box("Positive Drivers", cell["positive_drivers"])
                if cell.get("negative_drivers"):
                    body += _ai_box("Negative Drivers", cell["negative_drivers"])
                if cell.get("pattern"):
                    body += _ai_box("Pattern", cell["pattern"])
                cell_items.append(_collapsible(h_html, body))
            if cell_items:
                parts.append(f'<div class="section"><h3>AI Dimension Insights ({len(cell_items)})</h3>{"".join(cell_items)}</div>')

        html = _wrap_heatmap_html(
            f"Dimensions — Run #{run_id}",
            f"{len(dimensions)} dimensions &times; {len(entities)} entities &middot; {total_threads} threads",
            "\n".join(parts),
        )
        return _save_and_respond(html, f"dimensions_run{run_id}.html")
    finally:
        session.close()


# ===================================================================
#  6. Entities export
# ===================================================================

@router.get("/entities")
def export_entities(
    run_id: int = Query(...),
    project_id: int = Query(...),
    source_level: str = Query("all"),
    sample_n: int = Query(100),
):
    """Export Entities page: entity table with sentiment + AI summaries + sample threads."""
    from .analysis import pipeline_entity_explorer

    session = get_session()
    try:
        data = pipeline_entity_explorer(run_id=run_id, source_level=source_level)
        ent_list = data.get("entities", [])

        parts = []

        # Entity table
        if ent_list:
            ent_rows = ""
            for e in ent_list:
                name = e.get("entity", "")
                count = e.get("count", 0)
                tc = e.get("thread_count", 0)
                avg = e.get("avg_score", 0)
                pos = e.get("positive", 0)
                neg = e.get("negative", 0)
                neu = e.get("neutral", 0)
                mix = e.get("mixed", 0)
                ent_rows += (f'<tr><td style="font-weight:600">{_h(name)}</td>'
                             f'<td>{count:,}</td><td>{tc:,}</td>'
                             f'<td>{_score_badge(avg)}</td>'
                             f'<td>{_sentiment_bar(pos, neg, neu, mix)}</td></tr>')
            parts.append(f'<div class="section"><h3>Entity Overview ({len(ent_list)} entities)</h3>'
                         f'<table><tr><th>Entity</th><th>Mentions</th><th>Threads</th><th>Avg Score</th><th>Sentiment</th></tr>{ent_rows}</table></div>')

        # AI entity summaries (from meta-analysis if available)
        # Entity summaries are generated on-demand, check if cached in pipeline results
        summary_data = _load_meta_json(run_id, "entity_summaries.json")
        if summary_data and isinstance(summary_data, dict):
            sum_items = []
            for ent_name, summary_text in summary_data.items():
                sum_items.append(_collapsible(
                    f'{_h(ent_name)}',
                    _ai_box("AI Summary", summary_text),
                ))
            parts.append(f'<div class="section"><h3>AI Entity Summaries</h3>{"".join(sum_items)}</div>')

        # Sample threads
        es_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="entity_sentiment"
        ).filter((ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")).all()
        sample_urls = _sample_thread_urls(es_rows, sample_n)
        thread_data = _fetch_thread_contents(session, project_id, sample_urls)
        thread_cards = "".join(_thread_card(thread_data.get(u), u) for u in sample_urls)
        parts.append(f'<div class="section"><h2>Sample Threads ({len(sample_urls)})</h2>{thread_cards}</div>')

        html = _wrap_html(
            f"Entities — Run #{run_id}",
            f"{len(ent_list)} entities &middot; {source_level}-level",
            "\n".join(parts),
        )
        return _save_and_respond(html, f"entities_run{run_id}.html")
    finally:
        session.close()


# ===================================================================
#  7. Insights export
# ===================================================================

@router.get("/insights")
def export_insights(
    run_id: int = Query(...),
    project_id: int = Query(...),
    sample_n: int = Query(100),
):
    """Export Insights page: all insight runs with their categorized results + supporting posts."""
    session = get_session()
    try:
        # Load insight runs from the insights storage
        insights_dir = DATA_DIR / "logs" / "meta_analysis" / str(run_id)

        parts = []

        # Look for insight run files
        insight_files = sorted(insights_dir.glob("insights_run_*.json")) if insights_dir.exists() else []

        if not insight_files:
            # Try fetching via the API logic
            pass

        for fpath in insight_files:
            try:
                run_data = json_mod.loads(fpath.read_text(encoding="utf-8"))
                run_name = fpath.stem
                categories = run_data.get("categories", {})
                result = run_data.get("result", categories)
                filters = run_data.get("filters", {})
                model = run_data.get("model", "")
                ts = run_data.get("created_at", "")

                meta_line = f'{_h(model)} &middot; {_h(ts)}'
                if filters:
                    meta_line += f' &middot; Filters: {_h(json_mod.dumps(filters))}'

                cat_items = []
                for cat_name, insights_list in (result.items() if isinstance(result, dict) else []):
                    if not isinstance(insights_list, list):
                        continue
                    inner = ""
                    for ins in insights_list:
                        text = ins.get("insight", "") if isinstance(ins, dict) else str(ins)
                        post_ids = ins.get("posts", []) if isinstance(ins, dict) else []
                        inner += f'<div style="padding:4px 0;border-bottom:1px solid #f0f0f0"><span style="font-size:13px">{_h(text)}</span>'
                        if post_ids:
                            inner += f' <span class="badge" style="background:#eee;color:#333">{len(post_ids)} posts</span>'
                        inner += '</div>'
                    cat_items.append(_collapsible(
                        f'{_h(cat_name)} <span class="badge" style="background:#eee;color:#333">{len(insights_list)} insights</span>',
                        inner,
                        open_by_default=True,
                    ))
                parts.append(f'<div class="section"><h3>{_h(run_name)}</h3><div class="meta">{meta_line}</div>{"".join(cat_items)}</div>')
            except Exception:
                continue

        if not parts:
            parts.append('<div class="section"><h3>No insight runs found</h3></div>')

        # Sample threads
        es_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="entity_sentiment"
        ).filter((ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")).all()
        sample_urls = _sample_thread_urls(es_rows, sample_n)
        thread_data = _fetch_thread_contents(session, project_id, sample_urls)
        thread_cards = "".join(_thread_card(thread_data.get(u), u) for u in sample_urls)
        parts.append(f'<div class="section"><h2>Sample Threads ({len(sample_urls)})</h2>{thread_cards}</div>')

        html = _wrap_html(
            f"Insights — Run #{run_id}",
            f"{len(insight_files)} insight runs",
            "\n".join(parts),
        )
        return _save_and_respond(html, f"insights_run{run_id}.html")
    finally:
        session.close()


# ===================================================================
#  8. Trends export
# ===================================================================

@router.get("/trends")
def export_trends(
    run_id: int = Query(...),
    project_id: int = Query(...),
    bucket: str = Query("weekly"),
    source_level: str = Query("post"),
    sample_n: int = Query(100),
):
    """Export Trends: entity sentiment over time + topic trends as tables + sample threads."""
    from .analysis import pipeline_entity_sentiment_trend, pipeline_topic_trends

    session = get_session()
    try:
        # Entity sentiment trend
        trend_data = pipeline_entity_sentiment_trend(run_id=run_id, source_level=source_level, bucket=bucket)
        # Topic trends
        topic_data = pipeline_topic_trends(run_id=run_id, bucket=bucket)

        parts = []

        # Entity sentiment trend as table
        if trend_data and isinstance(trend_data, list):
            # Collect all entities
            all_ents = set()
            for row in trend_data:
                for e in (row.get("entities") or {}).keys():
                    all_ents.add(e)
            all_ents = sorted(all_ents)

            if all_ents:
                header = "<tr><th>Date</th>" + "".join(f'<th>{_h(e)}<br><span style="font-size:10px;color:#999">avg / count</span></th>' for e in all_ents) + "</tr>"
                tbl_rows = ""
                for row in trend_data:
                    date = row.get("date", "")
                    cells = ""
                    for e in all_ents:
                        ed = (row.get("entities") or {}).get(e, {})
                        avg = ed.get("avg_score")
                        cnt = ed.get("count", 0)
                        if cnt > 0:
                            cells += f'<td>{_score_badge(avg)} <span style="font-size:10px;color:#999">({cnt})</span></td>'
                        else:
                            cells += '<td style="color:#ccc">—</td>'
                    tbl_rows += f'<tr><td>{_h(date)}</td>{cells}</tr>'
                parts.append(f'<div class="section"><h3>Entity Sentiment Trend ({_h(bucket)})</h3>'
                             f'<table style="font-size:12px">{header}{tbl_rows}</table></div>')

        # Topic trends as table
        if topic_data and isinstance(topic_data, list):
            all_topics = set()
            for row in topic_data:
                for k in row.keys():
                    if k != "date":
                        all_topics.add(k)
            all_topics = sorted(all_topics)[:15]

            if all_topics:
                header = "<tr><th>Date</th>" + "".join(f'<th style="font-size:11px">{_h(t)}</th>' for t in all_topics) + "</tr>"
                tbl_rows = ""
                for row in topic_data:
                    date = row.get("date", "")
                    cells = "".join(f'<td>{row.get(t, 0):.0f}</td>' for t in all_topics)
                    tbl_rows += f'<tr><td>{_h(date)}</td>{cells}</tr>'
                parts.append(f'<div class="section"><h3>Topic Trends ({_h(bucket)})</h3>'
                             f'<table style="font-size:11px">{header}{tbl_rows}</table></div>')

        # Sample threads
        es_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="entity_sentiment"
        ).filter((ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")).all()
        sample_urls = _sample_thread_urls(es_rows, sample_n)
        thread_data = _fetch_thread_contents(session, project_id, sample_urls)
        thread_cards = "".join(_thread_card(thread_data.get(u), u) for u in sample_urls)
        parts.append(f'<div class="section"><h2>Sample Threads ({len(sample_urls)})</h2>{thread_cards}</div>')

        html = _wrap_html(
            f"Trends — Run #{run_id}",
            f"{_h(bucket)} &middot; {source_level}-level",
            "\n".join(parts),
        )
        return _save_and_respond(html, f"trends_run{run_id}.html")
    finally:
        session.close()


# ===================================================================
#  9. Posts export (enhanced HTML version of existing CSV)
# ===================================================================

@router.get("/posts")
def export_posts(
    run_id: int = Query(...),
    project_id: int = Query(...),
    sample_n: int = Query(100),
    keyword: Optional[str] = Query(None),
    sentiment: Optional[str] = Query(None),
    subreddit: Optional[str] = Query(None),
    entity_name: Optional[str] = Query(None),
    topic_name: Optional[str] = Query(None),
):
    """Export Posts page as searchable HTML with thread content."""
    from .analysis import posts_filtered

    session = get_session()
    try:
        # Get filtered posts via existing endpoint
        data = posts_filtered(
            project_id=project_id, run_id=run_id,
            keyword=keyword, sentiment=sentiment, subreddit=subreddit,
            entity_name=entity_name, topic_name=topic_name,
            page=1, page_size=min(sample_n, 100),
        )
        total = data.get("total", 0)
        posts = data.get("posts", [])

        parts = []

        # Posts table
        if posts:
            post_rows = ""
            for p in posts:
                sent = p.get("sentiment_label", "")
                sent_color = {"positive": "#52c41a", "negative": "#ff4d4f", "neutral": "#8c8c8c", "mixed": "#faad14"}.get(sent, "#888")
                post_rows += (
                    f'<tr><td><a href="{_h(p.get("source_url",""))}" target="_blank">{_h(p.get("title","")[:100])}</a></td>'
                    f'<td>r/{_h(p.get("subreddit",""))}</td>'
                    f'<td><span class="badge" style="background:{sent_color};color:#fff">{_h(sent)}</span></td>'
                    f'<td>{_h(p.get("intent",""))}</td>'
                    f'<td>{p.get("score",0)}</td>'
                    f'<td>{_h(p.get("date","")[:10])}</td></tr>'
                )
            parts.append(f'<div class="section"><h3>Posts ({total:,} total, showing {len(posts)})</h3>'
                         f'<table><tr><th>Title</th><th>Subreddit</th><th>Sentiment</th><th>Intent</th><th>Score</th><th>Date</th></tr>{post_rows}</table></div>')

        # Fetch thread content for these posts
        post_urls = [p.get("source_url", "") for p in posts if p.get("source_url")]
        sample_urls = random.sample(post_urls, min(sample_n, len(post_urls))) if post_urls else []
        thread_data = _fetch_thread_contents(session, project_id, sample_urls)
        thread_cards = "".join(_thread_card(thread_data.get(u), u) for u in sample_urls)

        filter_desc = []
        if keyword:
            filter_desc.append(f"keyword={keyword}")
        if sentiment:
            filter_desc.append(f"sentiment={sentiment}")
        if subreddit:
            filter_desc.append(f"subreddit={subreddit}")
        if entity_name:
            filter_desc.append(f"entity={entity_name}")
        if topic_name:
            filter_desc.append(f"topic={topic_name}")
        filter_text = ", ".join(filter_desc) if filter_desc else "no filters"

        parts.append(f'<div class="section"><h2>Thread Content ({len(sample_urls)} threads)</h2>{thread_cards}</div>')

        html = _wrap_html(
            f"Posts — Run #{run_id}",
            f"{total:,} total posts &middot; {filter_text}",
            "\n".join(parts),
        )
        return _save_and_respond(html, f"posts_run{run_id}.html")
    finally:
        session.close()


# ===================================================================
#  10. Period/Entity Comparison export
# ===================================================================

@router.get("/comparison")
def export_comparison(
    run_id: int = Query(...),
    project_id: int = Query(...),
    sample_n: int = Query(100),
):
    """Export comparison runs: AI-generated period or entity comparisons + sample threads."""
    session = get_session()
    try:
        # Load comparison runs from disk
        comparisons_dir = DATA_DIR / "logs" / "meta_analysis" / str(run_id)
        comp_files = sorted(comparisons_dir.glob("comparison_run_*.json")) if comparisons_dir.exists() else []

        parts = []

        for fpath in comp_files:
            try:
                comp = json_mod.loads(fpath.read_text(encoding="utf-8"))
                comp_type = comp.get("comparison_type", "period")
                model = comp.get("model", "")
                ts = comp.get("created_at", "")

                header_parts = [_h(comp_type).title() + " Comparison"]
                if comp.get("entity_a") and comp.get("entity_b"):
                    header_parts.append(f'{_h(comp["entity_a"])} vs {_h(comp["entity_b"])}')
                if comp.get("period_a") and comp.get("period_b"):
                    header_parts.append(f'{_h(comp["period_a"])} vs {_h(comp["period_b"])}')

                body = ""
                for field in ["summary", "period_a_profile", "period_b_profile", "entity_a_profile", "entity_b_profile"]:
                    if comp.get(field):
                        body += _ai_box(field.replace("_", " ").title(), comp[field])

                changes = comp.get("key_changes", [])
                if changes:
                    body += '<div style="margin-top:8px"><h4>Key Changes</h4><ul>' + "".join(
                        f'<li style="font-size:12px;margin-bottom:4px">{_h(c)}</li>' for c in changes
                    ) + '</ul></div>'

                emerging = comp.get("emerging_themes", [])
                if emerging:
                    body += '<div style="margin-top:8px"><h4>Emerging Themes</h4><ul>' + "".join(
                        f'<li style="font-size:12px;margin-bottom:4px">{_h(t)}</li>' for t in emerging
                    ) + '</ul></div>'

                parts.append(f'<div class="section">' + _collapsible(
                    " &middot; ".join(header_parts) + f' <span class="badge" style="background:#eee;color:#333">{_h(model)}</span>',
                    body,
                    open_by_default=True,
                ) + '</div>')
            except Exception:
                continue

        if not parts:
            parts.append('<div class="section"><h3>No comparison runs found</h3></div>')

        # Sample threads
        es_rows = session.query(ThreadAnalysisResult).filter_by(
            analysis_run_id=run_id, analysis_type="entity_sentiment"
        ).filter((ThreadAnalysisResult.error.is_(None)) | (ThreadAnalysisResult.error == "")).all()
        sample_urls = _sample_thread_urls(es_rows, sample_n)
        thread_data = _fetch_thread_contents(session, project_id, sample_urls)
        thread_cards = "".join(_thread_card(thread_data.get(u), u) for u in sample_urls)
        parts.append(f'<div class="section"><h2>Sample Threads ({len(sample_urls)})</h2>{thread_cards}</div>')

        html = _wrap_html(
            f"Comparison — Run #{run_id}",
            f"{len(comp_files)} comparison runs",
            "\n".join(parts),
        )
        return _save_and_respond(html, f"comparison_run{run_id}.html")
    finally:
        session.close()
