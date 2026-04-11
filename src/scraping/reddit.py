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
from urllib.parse import quote

from bs4 import BeautifulSoup

from .base import BaseScraper
from .schemas import DiscoveredLink, ScrapedPost, ScrapedComment, RelevanceResult
from ..db.store import (
    staging_path, read_jsonl, append_jsonl, write_jsonl,
    read_manifest, write_manifest, raw_path
)

logger = logging.getLogger(__name__)

REDDIT_BASE = "https://old.reddit.com"
REDDIT_JSON_BASE = "https://www.reddit.com"   # still used for thread .json fetches


class RedditScraper(BaseScraper):
    """Reddit scraper with multi-phase fault-tolerant pipeline."""

    def __init__(self, rate_limit_seconds: float = 4.0, max_workers: int = 1,
                 cancel_event=None):
        super().__init__(rate_limit_seconds=rate_limit_seconds,
                         max_workers=max_workers, cancel_event=cancel_event)

    # -------------------------------------------------------
    # Phase A: Discover (multi-source via JSON API)
    # -------------------------------------------------------
    def discover(self, job_id: str, subreddit: str = "", search_query: str = "",
                 subreddits: list[str] = None, search_queries: list[str] = None,
                 max_pages: int = 5, sort: str = "new", time_filter: str = "all",
                 search_sort: str = "relevance", search_time_filter: str = "year",
                 min_score: int = 0, min_comments: int = 0,
                 project_id: int = None,
                 cartesian_mode: bool = False,
                 max_posts_per_search: int = 0,
                 date_from: str = "", date_to: str = "",
                 **kwargs) -> int:
        """
        Discover thread links from one or more subreddits/search queries.
        Supports both single-source (subreddit/search_query) and
        multi-source (subreddits/search_queries) modes.

        When cartesian_mode=True, searches each search_query within each
        subreddit (subreddits × search_queries cartesian product).

        max_posts_per_search: if > 0, stop each individual search after this many posts.
        date_from/date_to: ISO date strings to filter threads by creation date.
        """
        # Build source list from all inputs
        sub_list = []
        query_list = []
        if subreddits:
            for s in subreddits:
                s = s.strip()
                if s and s not in sub_list:
                    sub_list.append(s)
        if subreddit and subreddit.strip() not in sub_list:
            sub_list.append(subreddit.strip())
        if search_queries:
            for q in search_queries:
                q = q.strip()
                if q and q not in query_list:
                    query_list.append(q)
        if search_query and search_query.strip() not in query_list:
            query_list.append(search_query.strip())

        # Build source list based on mode
        sources = []
        if cartesian_mode and sub_list and query_list:
            # Cartesian: search each query within each subreddit
            for sub in sub_list:
                for q in query_list:
                    sources.append({"type": "subreddit_search", "subreddit": sub, "query": q,
                                    "value": f"r/{sub}: {q}"})
        else:
            # Standard mode
            for s in sub_list:
                sources.append({"type": "subreddit", "value": s})
            for q in query_list:
                sources.append({"type": "search", "value": q})

        if not sources:
            raise ValueError("No subreddits or search queries provided")

        # Parse date filters
        date_from_dt = None
        date_to_dt = None
        if date_from:
            try:
                date_from_dt = datetime.fromisoformat(date_from).replace(tzinfo=timezone.utc)
            except ValueError:
                logger.warning(f"Invalid date_from: {date_from}, ignoring")
        if date_to:
            try:
                date_to_dt = datetime.fromisoformat(date_to).replace(tzinfo=timezone.utc)
            except ValueError:
                logger.warning(f"Invalid date_to: {date_to}, ignoring")

        manifest = read_manifest(job_id, project_id)
        if not manifest:
            manifest = {
                "job_id": job_id,
                "project_id": project_id,
                "phase": "discover",
                "source_type": "reddit",
                "sources": sources,
                "config": {"max_pages": max_pages, "sort": sort, "time_filter": time_filter,
                           "search_sort": search_sort, "search_time_filter": search_time_filter,
                           "min_score": min_score, "min_comments": min_comments,
                           "cartesian_mode": cartesian_mode,
                           "max_posts_per_search": max_posts_per_search,
                           "date_from": date_from, "date_to": date_to},
                "status": "discovering",
                "sources_completed": 0,
                "pages_completed": 0,
                "total_discovered": 0,
                "search_tracking": {},  # source_value -> {count, completed, after_param}
            }
            write_manifest(job_id, manifest, project_id)

        discovered_file = staging_path(job_id, project_id) / "discovered.jsonl"
        existing_urls = {r["url"] for r in read_jsonl(discovered_file)}
        sources_done = manifest.get("sources_completed", 0)
        search_tracking = manifest.get("search_tracking", {})

        for src_idx in range(sources_done, len(sources)):
            self._check_cancelled()  # stop immediately between sources
            source = sources[src_idx]
            src_type = source["type"]
            src_value = source.get("value", "")
            src_label = src_value
            logger.info(f"Discovering from {src_type}: {src_label} ({src_idx+1}/{len(sources)})...")

            # Track per-source progress
            src_key = f"{src_type}:{src_value}"
            if src_key not in search_tracking:
                search_tracking[src_key] = {"count": 0, "completed": False, "after_param": ""}
            src_track = search_tracking[src_key]
            source_count = src_track["count"]

            after_param = src_track.get("after_param", "")
            # Derive page limit from max_posts_per_search (25 posts per page)
            effective_max_pages = max_pages if max_pages else 40  # default ceiling
            if max_posts_per_search:
                effective_max_pages = (max_posts_per_search + 24) // 25  # ceil division
            for page_num in range(effective_max_pages):
                self._check_cancelled()  # stop immediately between pages
                if max_posts_per_search and source_count >= max_posts_per_search:
                    logger.info(f"  Reached max_posts_per_search ({max_posts_per_search}) for {src_label}")
                    break

                logger.info(f"  Page {page_num + 1}/{effective_max_pages}...")
                try:
                    # Build URL for old.reddit.com HTML scraping
                    if src_type == "subreddit":
                        url = f"{REDDIT_BASE}/r/{src_value}/{sort}"
                        if sort == "top" and time_filter:
                            url += f"?t={time_filter}"
                    elif src_type == "subreddit_search":
                        sub = source["subreddit"]
                        query = quote(source["query"], safe="")
                        url = f"{REDDIT_BASE}/r/{sub}/search?q={query}&restrict_sr=on&sort={search_sort}"
                        if search_time_filter and search_time_filter != "all":
                            url += f"&t={search_time_filter}"
                    else:
                        url = f"{REDDIT_BASE}/search?q={quote(src_value, safe='')}&sort={search_sort}"
                        if search_time_filter and search_time_filter != "all":
                            url += f"&t={search_time_filter}"

                    if after_param:
                        sep = "&" if "?" in url else "?"
                        url += f"{sep}count={page_num * 25}&after={after_param}"

                    resp = self._get(url)
                    html = resp.text
                    soup = BeautifulSoup(html, "html.parser")

                    # Parse posts — search results vs subreddit listings have different HTML
                    is_search = src_type in ("subreddit_search", "search")
                    if is_search:
                        post_divs = soup.find_all("div", class_="search-result")
                    else:
                        post_divs = soup.find_all("div", class_="thing", attrs={"data-fullname": True})
                    new_count = 0

                    for post_div in post_divs:
                        if max_posts_per_search and source_count >= max_posts_per_search:
                            break

                        if is_search:
                            # --- Search result parsing ---
                            fullname = post_div.get("data-fullname", "")
                            # Title + permalink
                            title_el = post_div.find("a", class_="search-title")
                            title = title_el.get_text(strip=True) if title_el else ""
                            permalink = title_el["href"] if title_el and title_el.get("href") else ""
                            if not permalink or "/comments/" not in permalink:
                                continue
                            post_url = permalink  # already absolute on old.reddit.com

                            # Score
                            score_el = post_div.find("span", class_="search-score")
                            score = 0
                            if score_el:
                                m = re.search(r"([\d,]+)", score_el.get_text())
                                if m:
                                    score = int(m.group(1).replace(",", ""))

                            # Comments count
                            comments_el = post_div.find("a", class_="search-comments")
                            num_comments = 0
                            if comments_el:
                                m = re.search(r"([\d,]+)", comments_el.get_text())
                                if m:
                                    num_comments = int(m.group(1).replace(",", ""))

                            # Timestamp
                            created = None
                            time_el = post_div.find("time")
                            if time_el and time_el.get("datetime"):
                                try:
                                    created = datetime.fromisoformat(time_el["datetime"].replace("Z", "+00:00"))
                                except (ValueError, TypeError):
                                    pass

                            # Subreddit
                            sub_el = post_div.find("a", class_="search-subreddit-link")
                            subreddit_name = ""
                            if sub_el:
                                subreddit_name = sub_el.get_text(strip=True).replace("r/", "")

                            # Snippet from search body
                            body_div = post_div.find("div", class_="search-result-body")
                            snippet = body_div.get_text(strip=True)[:300] if body_div else title[:300]

                            source_id = fullname.replace("t3_", "")
                        else:
                            # --- Subreddit listing parsing ---
                            data_type = post_div.get("data-type", "")
                            if data_type != "link":
                                continue

                            score = int(post_div.get("data-score", "0") or "0")
                            num_comments = int(post_div.get("data-comments-count", "0") or "0")

                            plink = post_div.get("data-permalink", "")
                            if not plink:
                                continue
                            post_url = f"{REDDIT_BASE}{plink}"
                            title_el = post_div.find("a", class_="title")
                            title = title_el.get_text(strip=True) if title_el else ""

                            created = None
                            time_el = post_div.find("time")
                            if time_el and time_el.get("datetime"):
                                try:
                                    created = datetime.fromisoformat(time_el["datetime"].replace("Z", "+00:00"))
                                except (ValueError, TypeError):
                                    pass
                            if not created:
                                ts = post_div.get("data-timestamp")
                                if ts:
                                    try:
                                        created = datetime.fromtimestamp(int(ts) / 1000, tz=timezone.utc)
                                    except (ValueError, TypeError, OSError):
                                        pass

                            subreddit_name = post_div.get("data-subreddit", "")
                            source_id = post_div.get("data-fullname", "").replace("t3_", "")
                            expando = post_div.find("div", class_="expando")
                            snippet = expando.get_text(strip=True)[:300] if expando else title[:300]

                        # --- Common filtering + storage ---
                        if min_score and score < min_score:
                            continue
                        if min_comments and num_comments < min_comments:
                            continue
                        if post_url in existing_urls:
                            continue

                        if created:
                            if date_from_dt and created < date_from_dt:
                                continue
                            if date_to_dt and created > date_to_dt:
                                continue

                        link = DiscoveredLink(
                            url=post_url,
                            title=title,
                            snippet=snippet,
                            score=score,
                            num_comments=num_comments,
                            subreddit=subreddit_name or source.get("subreddit", src_value if src_type == "subreddit" else ""),
                            source_id=source_id,
                            source_created_date=created,
                        )
                        append_jsonl(discovered_file, link.model_dump(mode="json"))
                        existing_urls.add(post_url)
                        new_count += 1
                        source_count += 1

                    # Find next page
                    next_btn = soup.find("a", rel="nofollow next")
                    if not next_btn:
                        next_btn = soup.select_one("span.next-button > a")
                    if next_btn and next_btn.get("href"):
                        m = re.search(r"after=([A-Za-z0-9_]+)", next_btn["href"])
                        after_param = m.group(1) if m else ""
                    else:
                        after_param = ""

                    manifest["total_discovered"] = len(existing_urls)
                    src_track["count"] = source_count
                    src_track["after_param"] = after_param
                    manifest["search_tracking"] = search_tracking
                    write_manifest(job_id, manifest, project_id)
                    logger.info(f"    {new_count} new (total: {len(existing_urls)})")

                    if not after_param:
                        break

                except Exception as e:
                    from .base import CancelledError as _CE
                    if isinstance(e, _CE):
                        # Save progress and let cancel propagate
                        manifest["search_tracking"] = search_tracking
                        manifest["sources_completed"] = src_idx
                        manifest["total_discovered"] = len(existing_urls)
                        write_manifest(job_id, manifest, project_id)
                        raise
                    logger.warning(f"Error on {src_label} page {page_num + 1}: {e} — skipping to next source")
                    manifest["search_tracking"] = search_tracking
                    write_manifest(job_id, manifest, project_id)
                    break  # skip remaining pages for this source, continue to next

            src_track["completed"] = True
            manifest["search_tracking"] = search_tracking
            manifest["sources_completed"] = src_idx + 1
            write_manifest(job_id, manifest, project_id)

        manifest["status"] = "discovered"
        manifest["phase"] = "preview"
        write_manifest(job_id, manifest, project_id)
        return len(existing_urls)

    # -------------------------------------------------------
    # Phase A2: Preview (fetch first page of each thread)
    # -------------------------------------------------------
    @staticmethod
    def _has_more_comments(children: list) -> bool:
        """Return True if the comment tree contains any 'more' nodes with IDs,
        meaning there are additional comments that weren't returned."""
        for child in children:
            if child.get("kind") == "more":
                ids = child.get("data", {}).get("children", [])
                if ids:  # non-empty 'more' node = there are hidden comments
                    return True
            elif child.get("kind") == "t1":
                replies = child.get("data", {}).get("replies")
                if isinstance(replies, dict):
                    reply_children = replies.get("data", {}).get("children", [])
                    if RedditScraper._has_more_comments(reply_children):
                        return True
        return False

    def preview_threads(self, job_id: str, max_comments: int = 10,
                        project_id: int = None, fetch_top_n: int = 0,
                        fetch_full: bool = False,
                        **kwargs) -> int:
        """
        Fetch each discovered thread with limit=500 to get the post body and
        as many comments as possible in one API call.  Comments are always
        parsed into full structured objects (no truncation).

        If all comments fit in the response (no 'more' nodes), the thread is
        marked ``full_fetched=True`` so the scrape phase can skip it.

        fetch_top_n: if > 0, only fetch the top N discovered items by score
                     (items already fetched in a previous run are always kept).
        fetch_full: if True, use no limit at all (Reddit default, may return
                    fewer top-level branches).  Otherwise limit=500.
        """
        discovered_file = staging_path(job_id, project_id) / "discovered.jsonl"
        items = read_jsonl(discovered_file)

        if not items:
            return 0

        # When fetch_top_n is set, select only the top-scoring items to fetch
        if fetch_top_n and fetch_top_n > 0:
            # Sort indices by score descending, pick top N that are not yet fetched
            unfetched = [(i, item.get("score", 0)) for i, item in enumerate(items)
                         if not item.get("preview_fetched")]
            unfetched.sort(key=lambda x: x[1], reverse=True)
            top_set = {i for i, _ in unfetched[:fetch_top_n]}
            pending_indices = [i for i, _ in unfetched[:fetch_top_n]]
            already_done = sum(1 for item in items if item.get("preview_fetched"))
            total = already_done + len(pending_indices)
            logger.info(f"fetch_top_n={fetch_top_n}: selected {len(pending_indices)} "
                        f"highest-scoring threads to fetch (of {len(items)} discovered)")
        else:
            total = len(items)
            pending_indices = []
            for idx, item in enumerate(items):
                if not item.get("preview_fetched"):
                    pending_indices.append(idx)
            already_done = total - len(pending_indices)
        if not pending_indices:
            return total

        logger.info(f"Fetching {len(pending_indices)} threads with limit=500 "
                     f"({already_done} already fetched, {self.max_workers} workers)...")

        # Build request specs for _get_many
        requests_spec = []
        for idx in pending_indices:
            item = items[idx]
            json_url = item["url"].rstrip("/") + ".json"
            params = {"raw_json": 1, "limit": 500}
            requests_spec.append({
                "index": idx,
                "url": json_url,
                "params": params,
            })

        # Thread-safe progress counter + periodic disk flush
        fetched_count = [already_done]
        _unsaved = [0]  # items changed since last flush
        count_lock = threading.Lock()

        def _flush_progress(done):
            """Save items to disk and update manifest."""
            write_jsonl(discovered_file, items)
            manifest = read_manifest(job_id, project_id) or {}
            manifest["total_previewed"] = done
            manifest["preview_progress"] = f"{done}/{total}"
            write_manifest(job_id, manifest, project_id)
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
                        items[idx]["author"] = post_data.get("author", "")
                        items[idx]["score"] = post_data.get("score", items[idx].get("score", 0))
                        items[idx]["source_created_utc"] = post_data.get("created_utc", 0)
                        # Always update source_created_date from the authoritative API timestamp
                        if post_data.get("created_utc"):
                            items[idx]["source_created_date"] = datetime.fromtimestamp(
                                post_data["created_utc"], tz=timezone.utc
                            ).isoformat()
                        items[idx]["source_id"] = post_data.get("id", "")

                        # Always parse the full comment tree
                        comment_children = data[1]["data"].get("children", []) if len(data) > 1 else []
                        all_comments = self._parse_comment_tree(comment_children)
                        items[idx]["comments"] = [c.model_dump(mode="json") for c in all_comments]
                        items[idx]["num_comments_fetched"] = len(all_comments)

                        # Check if all comments were returned (no 'more' nodes)
                        has_more = self._has_more_comments(comment_children)
                        items[idx]["full_fetched"] = not has_more
                        if not has_more:
                            items[idx]["comments_complete"] = True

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
        manifest = read_manifest(job_id, project_id) or {}
        manifest["status"] = "previewed"
        manifest["phase"] = "filter"
        manifest["total_previewed"] = previewed
        write_manifest(job_id, manifest, project_id)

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

        manifest = read_manifest(job_id, project_id)
        discovered = read_jsonl(staging_path(job_id, project_id) / "discovered.jsonl")
        filtered_file = staging_path(job_id, project_id) / "filtered.jsonl"

        # Load already-filtered URLs to support resume
        already_filtered = {r["url"] for r in read_jsonl(filtered_file)}
        to_filter = [d for d in discovered if d["url"] not in already_filtered]

        if not to_filter:
            manifest["status"] = "filtered"
            manifest["phase"] = "scrape"
            write_manifest(job_id, manifest, project_id)
            all_filtered = read_jsonl(filtered_file)
            return sum(1 for r in all_filtered if r.get("relevant"))

        client = get_client(azure_api_nano)
        model = azure_api_nano["deployment"]

        # Build system prompt for relevance filtering
        # Priority: explicit relevance_prompt param > auto-generated from extra_topics
        # relevance_prompt comes from job config (set in Data Sources or overridden in Pipeline)
        if relevance_prompt:
            system_prompt = relevance_prompt
            # Append topic context if extra_topics provided alongside custom prompt
            if extra_topics:
                system_prompt += (
                    f"\nTopics/aspects of interest:\n"
                    f"- {', '.join(extra_topics)}\n"
                )
        else:
            topic_context = ""
            if extra_topics:
                topic_context = (
                    f"\nTopics/aspects of interest:\n"
                    f"- {', '.join(extra_topics)}\n"
                )

            system_prompt = (
                "You are a relevance classifier. Given a Reddit post title, snippet, and "
                "optionally preview body and top comments, determine if the discussion is "
                "relevant to the topics of interest below. "
                "Focus on whether the post discusses any of the listed topics in a meaningful way. "
                "Do NOT filter based on specific company/brand mentions — later comments may "
                "contain that information even if the original post does not."
                f"{topic_context}\n"
                "Respond with JSON: {\"relevant\": true/false, \"score\": 0.0-1.0, \"reason\": \"...\"}"
            )

        # Build message batches (include all available fetched data)
        logger.info(f"Filtering {len(to_filter)} threads ({len(already_filtered)} already filtered)...")
        messages_list = []
        for item in to_filter:
            user_parts = [f"Title: {item['title']}"]
            if item.get("body"):
                user_parts.append(f"Body: {item['body']}")
            elif item.get("snippet"):
                user_parts.append(f"Snippet: {item['snippet']}")
            # Use structured comments if available, fall back to legacy top_comments
            comments = item.get("comments", [])
            if comments:
                cmt_lines = []
                for c in comments[:30]:
                    body = c.get("body", "") if isinstance(c, dict) else str(c)
                    if body:
                        cmt_lines.append(f"- {body}")
                if cmt_lines:
                    user_parts.append(f"Comments ({len(cmt_lines)}):\n" + "\n".join(cmt_lines))
            elif item.get("top_comments"):
                top_cmt_text = "\n".join(f"- {c}" for c in item["top_comments"][:10])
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
        write_manifest(job_id, manifest, project_id)
        return manifest["total_relevant"]

    # -------------------------------------------------------
    # Phase C: Full Scrape (concurrent)
    # -------------------------------------------------------
    def scrape_full(self, job_id: str, project_id: int = None, **kwargs) -> int:
        """Scrape full thread content for relevant items and register in DB.
        Progress is saved incrementally (every 10 items) for resume support.
        Items already full_fetched during the fetch phase are written directly
        to DB without re-downloading."""
        from ..db.models import get_session, RawPost, ScrapeJob

        manifest = read_manifest(job_id, project_id)
        filtered = read_jsonl(staging_path(job_id, project_id) / "filtered.jsonl")
        relevant = [r for r in filtered if r.get("relevant")]

        scraped_file = staging_path(job_id, project_id) / "scraped_urls.jsonl"
        already_scraped = {r["url"] for r in read_jsonl(scraped_file)}

        # Separate pending from already done
        pending = [r for r in relevant if r["url"] not in already_scraped]
        already_count = len(relevant) - len(pending)
        total = len(relevant)

        if not pending:
            manifest["status"] = "done"
            manifest["total_scraped"] = total
            write_manifest(job_id, manifest, project_id)
            return total

        # Build lookup of full_fetched items from discovered.jsonl
        discovered = read_jsonl(staging_path(job_id, project_id) / "discovered.jsonl")
        full_fetched_map = {it["url"]: it for it in discovered if it.get("full_fetched")}

        # Split pending into pre-fetched (no download needed) and needs-fetch
        prefetched = [r for r in pending if r["url"] in full_fetched_map]
        needs_fetch = [r for r in pending if r["url"] not in full_fetched_map]

        if prefetched:
            logger.info(f"{len(prefetched)} threads already fully fetched — writing to DB directly")

        logger.info(f"Scraping {len(needs_fetch)} threads with {self.max_workers} workers "
                     f"({already_count} already scraped, {len(prefetched)} pre-fetched, {total} total)...")

        # --- Write pre-fetched items to DB first (no network needed) ---
        session = get_session()
        count = already_count
        batch = 0

        for item in prefetched:
            disc = full_fetched_map[item["url"]]
            try:
                url = item["url"]
                sub = disc.get("subreddit", "unknown")
                source_id = disc.get("source_id", "")
                dest = raw_path("reddit", "thread", source_id or sub, project_id=project_id)

                # Reconstruct ScrapedPost from the stored discovered data
                comments = []
                for c in disc.get("comments", []):
                    comments.append(ScrapedComment(**c))
                created = None
                if disc.get("source_created_utc"):
                    created = datetime.fromtimestamp(disc["source_created_utc"], tz=timezone.utc)
                elif disc.get("source_created_date"):
                    try:
                        created = datetime.fromisoformat(str(disc["source_created_date"]))
                    except (ValueError, TypeError):
                        pass

                post = ScrapedPost(
                    source_type="reddit", source_url=url, source_id=source_id,
                    scrape_status="full",
                    title=disc.get("title", ""), body=disc.get("body", ""),
                    snippet=disc.get("snippet", ""),
                    author=disc.get("author", ""),
                    score=disc.get("score", 0),
                    num_comments=disc.get("num_comments", 0),
                    subreddit=sub, source_created_date=created,
                    comments=comments,
                )
                append_jsonl(dest / "posts.jsonl", post.model_dump(mode="json"))

                existing = session.query(RawPost).filter_by(source_url=url).first()
                if existing:
                    existing.scrape_status = "full"
                    existing.file_path = str(dest / "posts.jsonl")
                    existing.snippet = post.snippet
                else:
                    db_post = RawPost(
                        scrape_job_id=job_id, source_type="reddit",
                        source_url=url, scrape_status="full",
                        file_path=str(dest / "posts.jsonl"),
                        title=post.title, snippet=post.snippet,
                        author=post.author, source_created_date=created,
                        score=post.score, num_comments=post.num_comments,
                        subreddit=sub,
                    )
                    session.add(db_post)

                append_jsonl(scraped_file, {"url": url, "source_id": source_id})
                count += 1
                batch += 1
                if batch >= 10:
                    session.commit()
                    manifest["total_scraped"] = count
                    write_manifest(job_id, manifest, project_id)
                    batch = 0
            except Exception as e:
                logger.error(f"DB write failed for pre-fetched {item['url']}: {e}")

        if batch > 0:
            session.commit()
            manifest["total_scraped"] = count
            write_manifest(job_id, manifest, project_id)
            batch = 0
        if prefetched:
            logger.info(f"Wrote {len(prefetched)} pre-fetched threads to DB (total: {count}/{total})")

        # --- Network-fetch remaining threads ---
        if not needs_fetch:
            session.close()
            manifest["status"] = "done"
            manifest["total_scraped"] = count
            write_manifest(job_id, manifest, project_id)
            return count

        # Build request specs
        requests_spec = []
        for i, item in enumerate(needs_fetch):
            json_url = item["url"].rstrip("/") + ".json"
            requests_spec.append({
                "index": i,
                "url": json_url,
                "params": {"raw_json": 1},
            })

        # Collect scraped posts thread-safely
        scraped_posts = [None] * len(needs_fetch)
        scrape_count = [count]
        count_lock = threading.Lock()

        def on_result(idx, resp, err):
            if err:
                logger.error(f"Failed to scrape {needs_fetch[idx]['url']}: {err}")
                return
            try:
                data = resp.json()
                post = self._parse_thread_json(needs_fetch[idx]["url"], data)
                if post:
                    scraped_posts[idx] = post
                    with count_lock:
                        scrape_count[0] += 1
                        done = scrape_count[0]
                    if done % 10 == 0 or done == total:
                        logger.info(f"Scrape progress: {done}/{total} ({done*100//total}%)")
            except Exception as parse_err:
                logger.error(f"Parse failed for {needs_fetch[idx]['url']}: {parse_err}")

        try:
            self._get_many(requests_spec, on_result=on_result, desc="threads")
        except Exception:
            logger.info(f"Scrape interrupted — saving {scrape_count[0]}/{total} to DB...")

        # DB writes (sequential) — commit every 10 for resume safety
        batch = 0
        for i, post in enumerate(scraped_posts):
            if post is None:
                continue
            try:
                sub = post.subreddit or "unknown"
                dest = raw_path("reddit", "thread", post.source_id or sub, project_id=project_id)
                append_jsonl(dest / "posts.jsonl", post.model_dump(mode="json"))

                existing = session.query(RawPost).filter_by(source_url=post.source_url).first()
                if existing:
                    existing.scrape_status = "full"
                    existing.file_path = str(dest / "posts.jsonl")
                    existing.snippet = post.snippet
                else:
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

                append_jsonl(scraped_file, {"url": needs_fetch[i]["url"], "source_id": post.source_id})
                count += 1
                batch += 1

                # Commit every 10 items for resume safety
                if batch >= 10:
                    session.commit()
                    manifest["total_scraped"] = count
                    write_manifest(job_id, manifest, project_id)
                    batch = 0
            except Exception as e:
                logger.error(f"DB write failed for {needs_fetch[i]['url']}: {e}")

        session.commit()
        session.close()

        manifest["status"] = "done"
        manifest["total_scraped"] = count
        write_manifest(job_id, manifest, project_id)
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
