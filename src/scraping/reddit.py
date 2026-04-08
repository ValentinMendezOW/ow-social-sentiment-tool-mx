"""
Reddit scraper — 3-phase pipeline.
Phase A: Discover thread links from subreddit listings or search results.
Phase B: LLM relevance filtering on titles + snippets.
Phase C: Full scrape of relevant threads (post + comment tree).
"""
import json
import logging
import re
import threading
from datetime import datetime, timezone

from .base import BaseScraper
from .schemas import DiscoveredLink, ScrapedPost, ScrapedComment, RelevanceResult
from ..db.store import (
    staging_path, read_jsonl, append_jsonl, write_jsonl,
    read_manifest, write_manifest, raw_path
)

logger = logging.getLogger(__name__)

REDDIT_JSON_BASE = "https://old.reddit.com"


class RedditScraper(BaseScraper):
    """Reddit scraper with multi-phase fault-tolerant pipeline."""

    def __init__(self, rate_limit_seconds: float = 2.5, max_workers: int = 1,
                 cancel_event=None):
        super().__init__(rate_limit_seconds=rate_limit_seconds,
                         max_workers=max_workers, cancel_event=cancel_event)

    # -------------------------------------------------------
    # Phase A: Discover (multi-source via JSON API)
    # -------------------------------------------------------
    def discover(self, job_id: str, subreddit: str = "", search_query: str = "",
                 subreddits: list[str] = None, search_queries: list[str] = None,
                 max_pages: int = 5, sort: str = "new", time_filter: str = "all",
                 min_score: int = 0, min_comments: int = 0, **kwargs) -> int:
        """
        Discover thread links from one or more subreddits/search queries.
        Supports both single-source (subreddit/search_query) and
        multi-source (subreddits/search_queries) modes.
        """
        # Build source list from all inputs
        sources = []
        if subreddits:
            for s in subreddits:
                s = s.strip()
                if s:
                    sources.append({"type": "subreddit", "value": s})
        if subreddit and not any(src["value"] == subreddit for src in sources):
            sources.append({"type": "subreddit", "value": subreddit.strip()})
        if search_queries:
            for q in search_queries:
                q = q.strip()
                if q:
                    sources.append({"type": "search", "value": q})
        if search_query and not any(src["value"] == search_query for src in sources):
            sources.append({"type": "search", "value": search_query.strip()})

        if not sources:
            raise ValueError("No subreddits or search queries provided")

        manifest = read_manifest(job_id)
        if not manifest:
            manifest = {
                "job_id": job_id,
                "phase": "discover",
                "source_type": "reddit",
                "sources": sources,
                "config": {"max_pages": max_pages, "sort": sort, "time_filter": time_filter,
                           "min_score": min_score, "min_comments": min_comments},
                "status": "discovering",
                "sources_completed": 0,
                "pages_completed": 0,
                "total_discovered": 0,
            }
            write_manifest(job_id, manifest)

        discovered_file = staging_path(job_id) / "discovered.jsonl"
        existing_urls = {r["url"] for r in read_jsonl(discovered_file)}
        sources_done = manifest.get("sources_completed", 0)

        for src_idx in range(sources_done, len(sources)):
            source = sources[src_idx]
            src_type = source["type"]
            src_value = source["value"]
            logger.info(f"Discovering from {src_type}: {src_value} ({src_idx+1}/{len(sources)})...")

            after_param = ""
            for page_num in range(max_pages):
                logger.info(f"  Page {page_num + 1}/{max_pages}...")
                try:
                    if src_type == "subreddit":
                        url = f"{REDDIT_JSON_BASE}/r/{src_value}/{sort}.json"
                        params = {"limit": 25, "raw_json": 1}
                        if sort == "top" and time_filter:
                            params["t"] = time_filter
                    else:
                        url = f"{REDDIT_JSON_BASE}/search.json"
                        params = {"limit": 25, "raw_json": 1, "q": src_value,
                                  "sort": sort, "type": "link"}
                        if sort == "top" and time_filter:
                            params["t"] = time_filter

                    if after_param:
                        params["after"] = after_param

                    resp = self._get(url, params=params)
                    data = resp.json()
                    children = data.get("data", {}).get("children", [])
                    new_count = 0

                    for child in children:
                        if child.get("kind") != "t3":
                            continue
                        post = child["data"]
                        # Apply min_score / min_comments filters
                        if min_score and post.get("score", 0) < min_score:
                            continue
                        if min_comments and post.get("num_comments", 0) < min_comments:
                            continue
                        permalink = post.get("permalink", "")
                        post_url = f"{REDDIT_JSON_BASE}{permalink}" if permalink else ""
                        if not post_url or post_url in existing_urls:
                            continue

                        created = None
                        if post.get("created_utc"):
                            try:
                                created = datetime.fromtimestamp(post["created_utc"], tz=timezone.utc)
                            except (ValueError, TypeError, OSError):
                                pass

                        snippet_text = post.get("selftext", "")[:300] if post.get("selftext") else post.get("title", "")[:300]

                        link = DiscoveredLink(
                            url=post_url,
                            title=post.get("title", ""),
                            snippet=snippet_text,
                            score=post.get("score", 0),
                            num_comments=post.get("num_comments", 0),
                            subreddit=post.get("subreddit", src_value if src_type == "subreddit" else ""),
                            source_id=post.get("id", ""),
                            source_created_date=created,
                        )
                        append_jsonl(discovered_file, link.model_dump(mode="json"))
                        existing_urls.add(post_url)
                        new_count += 1

                    after_param = data.get("data", {}).get("after", "") or ""
                    manifest["total_discovered"] = len(existing_urls)
                    write_manifest(job_id, manifest)
                    logger.info(f"    {new_count} new (total: {len(existing_urls)})")

                    if not after_param:
                        break

                except Exception as e:
                    logger.error(f"Error on {src_value} page {page_num + 1}: {e}")
                    manifest["status"] = "error"
                    manifest["error"] = str(e)
                    write_manifest(job_id, manifest)
                    raise

            manifest["sources_completed"] = src_idx + 1
            write_manifest(job_id, manifest)

        manifest["status"] = "discovered"
        manifest["phase"] = "preview"
        write_manifest(job_id, manifest)
        return len(existing_urls)

    # -------------------------------------------------------
    # Phase A2: Preview (fetch first page of each thread)
    # -------------------------------------------------------
    def preview_threads(self, job_id: str, max_comments: int = 10, **kwargs) -> int:
        """
        Fetch the first page of each discovered thread to get full selftext
        and top comments. Uses concurrent workers for speed.
        Progress is saved to disk periodically so it can resume after cancel/crash.
        """
        discovered_file = staging_path(job_id) / "discovered.jsonl"
        items = read_jsonl(discovered_file)

        if not items:
            return 0

        total = len(items)
        # Separate already-fetched from pending
        pending_indices = []
        for idx, item in enumerate(items):
            if not item.get("preview_fetched"):
                pending_indices.append(idx)

        already_done = total - len(pending_indices)
        if not pending_indices:
            return total

        logger.info(f"Fetching content for {len(pending_indices)} threads "
                     f"({already_done} already fetched, {self.max_workers} workers, "
                     f"body + top {max_comments} comments each)...")

        # Build request specs for _get_many
        requests_spec = []
        for idx in pending_indices:
            item = items[idx]
            json_url = item["url"].rstrip("/") + ".json"
            requests_spec.append({
                "index": idx,
                "url": json_url,
                "params": {"raw_json": 1, "limit": max_comments},
            })

        # Thread-safe progress counter + periodic disk flush
        fetched_count = [already_done]
        _unsaved = [0]  # items changed since last flush
        count_lock = threading.Lock()

        def _flush_progress(done):
            """Save items to disk and update manifest."""
            write_jsonl(discovered_file, items)
            manifest = read_manifest(job_id) or {}
            manifest["total_previewed"] = done
            manifest["preview_progress"] = f"{done}/{total}"
            write_manifest(job_id, manifest)
            _unsaved[0] = 0

        def on_result(idx, resp, err):
            with count_lock:
                fetched_count[0] += 1
                _unsaved[0] += 1
                done = fetched_count[0]
                unsaved = _unsaved[0]

            if err:
                logger.warning(f"Fetch failed for {items[idx].get('url', '?')}: {err}")
                # Do NOT mark as fetched — leave for retry on next run
            else:
                try:
                    data = resp.json()
                    if isinstance(data, list) and len(data) >= 1:
                        post_data = data[0]["data"]["children"][0]["data"]
                        items[idx]["body"] = post_data.get("selftext", "")
                        items[idx]["snippet"] = (post_data.get("title", "") + " " + post_data.get("selftext", ""))[:500]
                        top_comments = []
                        if len(data) > 1:
                            for child in data[1]["data"].get("children", [])[:max_comments]:
                                if child.get("kind") == "t1":
                                    body = child["data"].get("body", "")
                                    if body:
                                        top_comments.append(body[:500])
                        items[idx]["top_comments"] = top_comments
                    items[idx]["preview_fetched"] = True
                except Exception as parse_err:
                    logger.warning(f"Parse failed for {items[idx].get('url', '?')}: {parse_err}")
                    # Do NOT mark as fetched — leave for retry

            # Save to disk every 10 items
            if unsaved >= 10 or done == total:
                with count_lock:
                    _flush_progress(done)
                logger.info(f"Fetched {done}/{total} threads ({done*100//total}%) — saved to disk")

        try:
            self._get_many(requests_spec, on_result=on_result, desc="threads")
        except Exception:
            # On cancel or error, flush whatever we have
            done = fetched_count[0]
            if _unsaved[0] > 0:
                _flush_progress(done)
                logger.info(f"Interrupted — saved {done}/{total} fetched threads to disk")
            raise

        # Final write (in case last batch wasn't a multiple of 10)
        write_jsonl(discovered_file, items)

        previewed = sum(1 for it in items if it.get("preview_fetched"))
        manifest = read_manifest(job_id) or {}
        manifest["status"] = "previewed"
        manifest["phase"] = "filter"
        manifest["total_previewed"] = previewed
        write_manifest(job_id, manifest)

        logger.info(f"Fetch complete: {previewed} threads enriched.")
        return previewed

    # -------------------------------------------------------
    # Phase B: LLM Relevance Filter
    # -------------------------------------------------------
    def filter_relevant(self, job_id: str, project_id: int,
                        relevance_prompt: str = "", threshold: float = 0.5,
                        extra_topics: list[str] = None,
                        **kwargs) -> int:
        """
        Filter discovered links using LLM. Reads discovered.jsonl,
        writes filtered.jsonl with relevant=True/False.
        """
        from ..llm.gpt_config import azure_api_nano
        from ..llm.gpt_tools import get_client, parallel_run_gpt, parse_json_string

        manifest = read_manifest(job_id)
        discovered = read_jsonl(staging_path(job_id) / "discovered.jsonl")
        filtered_file = staging_path(job_id) / "filtered.jsonl"

        # Load already-filtered URLs to support resume
        already_filtered = {r["url"] for r in read_jsonl(filtered_file)}
        to_filter = [d for d in discovered if d["url"] not in already_filtered]

        if not to_filter:
            manifest["status"] = "filtered"
            manifest["phase"] = "scrape"
            write_manifest(job_id, manifest)
            all_filtered = read_jsonl(filtered_file)
            return sum(1 for r in all_filtered if r.get("relevant"))

        client = get_client(azure_api_nano)
        model = azure_api_nano["deployment"]

        # Build project-aware system prompt
        if relevance_prompt:
            system_prompt = relevance_prompt
        else:
            from ..db.models import get_session as get_db_session, Project
            project_context = ""
            if project_id:
                db = get_db_session()
                proj = db.query(Project).get(project_id)
                if proj:
                    target_line = proj.target_company
                    target_aliases = proj.get_target_aliases()
                    if target_aliases:
                        target_line += f" (also known as: {', '.join(target_aliases)})"

                    comp_lines = []
                    comp_aliases = proj.get_competitor_aliases()
                    for c in (proj.get_competitors() or []):
                        aliases = comp_aliases.get(c, [])
                        if aliases:
                            comp_lines.append(f"{c} (aka: {', '.join(aliases)})")
                        else:
                            comp_lines.append(c)

                    # Merge project aspects with extra_topics from job config
                    all_aspects = list(proj.get_aspect_categories() or [])
                    if extra_topics:
                        all_aspects.extend(t for t in extra_topics if t not in all_aspects)

                    project_context = (
                        f"\nProject context:\n"
                        f"- Target company/brand: {target_line}\n"
                        f"- Competitors: {', '.join(comp_lines)}\n"
                        f"- Aspects/topics of interest: {', '.join(all_aspects)}\n"
                    )
                db.close()

            system_prompt = (
                "You are a relevance classifier. Given a Reddit post title, snippet, and "
                "optionally preview body and top comments, determine if it is relevant "
                "to the analysis goals below."
                f"{project_context}\n"
                "A post is relevant if it discusses the target company, its competitors, "
                "or the aspects of interest in a meaningful way. "
                "Respond with JSON: {\"relevant\": true/false, \"score\": 0.0-1.0, \"reason\": \"...\"}"
            )

        # Build message batches (include preview data if available)
        logger.info(f"Filtering {len(to_filter)} threads ({len(already_filtered)} already filtered)...")
        messages_list = []
        for item in to_filter:
            user_parts = [f"Title: {item['title']}"]
            if item.get("body"):
                user_parts.append(f"Body: {item['body'][:1000]}")
            elif item.get("snippet"):
                user_parts.append(f"Snippet: {item['snippet']}")
            if item.get("top_comments"):
                top_cmt_text = "\n".join(f"- {c[:200]}" for c in item["top_comments"][:5])
                user_parts.append(f"Top comments:\n{top_cmt_text}")
            messages_list.append([
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": "\n".join(user_parts)}
            ])

        results = parallel_run_gpt(
            client=client, model_name=model, messages_list=messages_list,
            response_type="json", max_tokens=150, max_workers=8
        )

        relevant_count = 0
        for item, result in zip(to_filter, results):
            try:
                parsed = parse_json_string(result) if isinstance(result, str) else result
                is_relevant = parsed.get("relevant", False) if isinstance(parsed, dict) else False
                score = float(parsed.get("score", 0.0)) if isinstance(parsed, dict) else 0.0
                reason = parsed.get("reason", "") if isinstance(parsed, dict) else ""
            except Exception:
                is_relevant = False
                score = 0.0
                reason = "parse_error"

            rel = RelevanceResult(
                url=item["url"], title=item["title"],
                snippet=item.get("snippet", ""),
                relevant=is_relevant and score >= threshold,
                relevance_score=score, reason=reason
            )
            append_jsonl(filtered_file, rel.model_dump(mode="json"))
            if rel.relevant:
                relevant_count += 1

        manifest["status"] = "filtered"
        manifest["phase"] = "scrape"
        manifest["total_relevant"] = relevant_count + sum(
            1 for r in read_jsonl(filtered_file) if r.get("relevant") and r["url"] in already_filtered
        )
        write_manifest(job_id, manifest)
        return manifest["total_relevant"]

    # -------------------------------------------------------
    # Phase C: Full Scrape (concurrent)
    # -------------------------------------------------------
    def scrape_full(self, job_id: str, **kwargs) -> int:
        """Scrape full thread content for relevant items and register in DB.
        Progress is saved incrementally (every 10 items) for resume support."""
        from ..db.models import get_session, RawPost, ScrapeJob

        manifest = read_manifest(job_id)
        filtered = read_jsonl(staging_path(job_id) / "filtered.jsonl")
        relevant = [r for r in filtered if r.get("relevant")]

        scraped_file = staging_path(job_id) / "scraped_urls.jsonl"
        already_scraped = {r["url"] for r in read_jsonl(scraped_file)}

        # Separate pending from already done
        pending = [r for r in relevant if r["url"] not in already_scraped]
        already_count = len(relevant) - len(pending)
        total = len(relevant)

        if not pending:
            manifest["status"] = "done"
            manifest["total_scraped"] = total
            write_manifest(job_id, manifest)
            return total

        logger.info(f"Scraping {len(pending)} threads with {self.max_workers} workers "
                     f"({already_count} already scraped, {total} total)...")

        # Build request specs
        requests_spec = []
        for i, item in enumerate(pending):
            json_url = item["url"].rstrip("/") + ".json"
            requests_spec.append({
                "index": i,
                "url": json_url,
                "params": {"raw_json": 1},
            })

        # Collect scraped posts thread-safely
        scraped_posts = [None] * len(pending)
        scrape_count = [already_count]
        count_lock = threading.Lock()

        def on_result(idx, resp, err):
            if err:
                logger.error(f"Failed to scrape {pending[idx]['url']}: {err}")
                return
            try:
                data = resp.json()
                post = self._parse_thread_json(pending[idx]["url"], data)
                if post:
                    scraped_posts[idx] = post
                    with count_lock:
                        scrape_count[0] += 1
                        done = scrape_count[0]
                    if done % 10 == 0 or done == total:
                        logger.info(f"Scrape progress: {done}/{total} ({done*100//total}%)")
            except Exception as parse_err:
                logger.error(f"Parse failed for {pending[idx]['url']}: {parse_err}")

        try:
            self._get_many(requests_spec, on_result=on_result, desc="threads")
        except Exception:
            logger.info(f"Scrape interrupted — saving {scrape_count[0]}/{total} to DB...")

        # DB writes (sequential) — commit every 10 for resume safety
        session = get_session()
        count = already_count
        batch = 0
        for i, post in enumerate(scraped_posts):
            if post is None:
                continue
            try:
                sub = post.subreddit or "unknown"
                dest = raw_path("reddit", "thread", post.source_id or sub)
                append_jsonl(dest / "posts.jsonl", post.model_dump(mode="json"))

                existing = session.query(RawPost).filter_by(source_url=post.source_url).first()
                if not existing:
                    db_post = RawPost(
                        scrape_job_id=job_id,
                        source_type="reddit",
                        source_url=post.source_url,
                        scrape_status="full",
                        file_path=str(dest / "posts.jsonl"),
                        title=post.title,
                        snippet=post.snippet,
                        author=post.author,
                        source_created_date=post.source_created_date,
                        score=post.score,
                        num_comments=post.num_comments,
                        subreddit=post.subreddit,
                    )
                    session.add(db_post)

                append_jsonl(scraped_file, {"url": pending[i]["url"], "source_id": post.source_id})
                count += 1
                batch += 1

                # Commit every 10 items for resume safety
                if batch >= 10:
                    session.commit()
                    manifest["total_scraped"] = count
                    write_manifest(job_id, manifest)
                    batch = 0
            except Exception as e:
                logger.error(f"DB write failed for {pending[i]['url']}: {e}")

        session.commit()
        session.close()

        manifest["status"] = "done"
        manifest["total_scraped"] = count
        write_manifest(job_id, manifest)
        return count

    def _scrape_thread(self, url: str) -> ScrapedPost | None:
        """Scrape a single Reddit thread via JSON API (sequential fallback)."""
        json_url = url.rstrip("/") + ".json"
        try:
            resp = self._get(json_url, params={"raw_json": 1})
            data = resp.json()
        except Exception as e:
            logger.error(f"Failed to fetch thread JSON {json_url}: {e}")
            return None
        return self._parse_thread_json(url, data)

    def _parse_thread_json(self, url: str, data) -> ScrapedPost | None:
        """Parse Reddit thread JSON response into a ScrapedPost."""
        if not isinstance(data, list) or len(data) < 1:
            return None

        # Parse post
        post_data = data[0]["data"]["children"][0]["data"]
        post = ScrapedPost(
            source_type="reddit",
            source_url=url,
            source_id=post_data.get("id", ""),
            scrape_status="full",
            title=post_data.get("title", ""),
            body=post_data.get("selftext", ""),
            snippet=(post_data.get("title", "") + " " + post_data.get("selftext", ""))[:300],
            author=post_data.get("author", ""),
            score=post_data.get("score", 0),
            num_comments=post_data.get("num_comments", 0),
            subreddit=post_data.get("subreddit", ""),
            source_created_date=datetime.fromtimestamp(
                post_data.get("created_utc", 0), tz=timezone.utc
            ) if post_data.get("created_utc") else None,
            metadata={
                "permalink": post_data.get("permalink", ""),
                "url": post_data.get("url", ""),
                "is_self": post_data.get("is_self", True),
            }
        )

        # Parse comments
        if len(data) > 1:
            post.comments = self._parse_comment_tree(data[1]["data"].get("children", []))

        return post

    def _parse_comment_tree(self, children: list, depth: int = 0) -> list[ScrapedComment]:
        """Recursively parse Reddit comment tree."""
        comments = []
        for child in children:
            if child.get("kind") != "t1":
                continue
            cdata = child["data"]
            comment = ScrapedComment(
                comment_id=cdata.get("id", ""),
                parent_id=cdata.get("parent_id", ""),
                author=cdata.get("author", ""),
                body=cdata.get("body", ""),
                score=cdata.get("score", 0),
                depth=depth,
                created_date=datetime.fromtimestamp(
                    cdata.get("created_utc", 0), tz=timezone.utc
                ) if cdata.get("created_utc") else None,
            )
            comments.append(comment)

            # Recurse into replies
            replies = cdata.get("replies")
            if isinstance(replies, dict):
                reply_children = replies.get("data", {}).get("children", [])
                comments.extend(self._parse_comment_tree(reply_children, depth + 1))

        return comments
