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
import unicodedata
from datetime import datetime, timezone
from urllib.parse import quote

from bs4 import BeautifulSoup

from .base import BaseScraper, CancelledError
from .schemas import DiscoveredLink, ScrapedPost, ScrapedComment, RelevanceResult
from ..db.store import (
    staging_path, read_jsonl, append_jsonl, write_jsonl,
    read_manifest, write_manifest, raw_path
)

logger = logging.getLogger(__name__)

REDDIT_BASE = "https://old.reddit.com"
REDDIT_JSON_BASE = "https://www.reddit.com"   # still used for thread .json fetches


def _fold_text(value: str) -> str:
    """Lowercase text and strip accents for robust Spanish/Mexico matching."""
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    return text.casefold()


def _normalize_subreddit(value: str) -> str:
    value = str(value or "").strip()
    if value.startswith("/r/"):
        value = value[3:]
    elif value.lower().startswith("r/"):
        value = value[2:]
    return value.strip().casefold()


def _normalize_subreddit_set(values) -> set[str]:
    if not values:
        return set()
    if isinstance(values, str):
        values = [v.strip() for v in values.split(",")]
    return {_normalize_subreddit(v) for v in values if str(v or "").strip()}


def _normalize_term_list(values) -> list[str]:
    if not values:
        return []
    if isinstance(values, str):
        values = [v.strip() for v in values.split(",")]
    return [_fold_text(v) for v in values if str(v or "").strip()]


def _build_market_filter(
    subreddit_allowlist=None,
    subreddit_blocklist=None,
    market_keywords=None,
    require_market_signal=False,
    kwargs=None,
) -> dict:
    kwargs = kwargs or {}
    allow_values = (
        subreddit_allowlist
        or kwargs.get("allowed_subreddits")
        or kwargs.get("subreddit_whitelist")
        or []
    )
    block_values = (
        subreddit_blocklist
        or kwargs.get("blocked_subreddits")
        or kwargs.get("subreddit_blacklist")
        or []
    )
    keyword_values = (
        market_keywords
        or kwargs.get("market_terms")
        or kwargs.get("required_terms")
        or []
    )
    require_signal = bool(
        require_market_signal
        or kwargs.get("require_mx_signal")
        or kwargs.get("require_market_keyword")
    )
    return {
        "allow_subreddits": _normalize_subreddit_set(allow_values),
        "block_subreddits": _normalize_subreddit_set(block_values),
        "market_keywords": _normalize_term_list(keyword_values),
        "require_market_signal": require_signal,
    }


def _passes_market_filter(item: dict, filters: dict) -> tuple[bool, str]:
    sub = _normalize_subreddit(item.get("subreddit", ""))
    allow = filters.get("allow_subreddits") or set()
    block = filters.get("block_subreddits") or set()
    terms = filters.get("market_keywords") or []

    if block and sub in block:
        return False, f"blocked subreddit: {item.get('subreddit', '')}"
    if allow and sub not in allow:
        return False, f"subreddit not in allowlist: {item.get('subreddit', '')}"
    if filters.get("require_market_signal") and terms:
        haystack = _fold_text(
            " ".join([
                item.get("title", ""),
                item.get("snippet", ""),
                item.get("body", ""),
                item.get("subreddit", ""),
            ])
        )
        if not any(term in haystack for term in terms):
            return False, "missing market signal"
    return True, ""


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
                 subreddit_allowlist: list[str] = None,
                 subreddit_blocklist: list[str] = None,
                 market_keywords: list[str] = None,
                 require_market_signal: bool = False,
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
        market_filter = _build_market_filter(
            subreddit_allowlist=subreddit_allowlist,
            subreddit_blocklist=subreddit_blocklist,
            market_keywords=market_keywords,
            require_market_signal=require_market_signal,
            kwargs=kwargs,
        )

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
                           "date_from": date_from, "date_to": date_to,
                           "subreddit_allowlist": sorted(market_filter["allow_subreddits"]),
                           "subreddit_blocklist": sorted(market_filter["block_subreddits"]),
                           "require_market_signal": market_filter["require_market_signal"]},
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

                        candidate_subreddit = (
                            subreddit_name
                            or source.get("subreddit")
                            or (src_value if src_type == "subreddit" else "")
                        )
                        passes, reason = _passes_market_filter({
                            "subreddit": candidate_subreddit,
                            "title": title,
                            "snippet": snippet,
                        }, market_filter)
                        if not passes:
                            logger.debug("Skipping discovered Reddit result: %s", reason)
                            continue

                        link = DiscoveredLink(
                            url=post_url,
                            title=title,
                            snippet=snippet,
                            score=score,
                            num_comments=num_comments,
                            subreddit=candidate_subreddit,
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
                    logger.info(f"    {new_count} new, {len(post_divs)} on page (total: {len(existing_urls)})")

                    if not after_param:
                        logger.info(f"  No more pages from Reddit for {src_label} (Reddit returned no 'next' link after page {page_num + 1})")
                        break
                    if len(post_divs) == 0:
                        logger.info(f"  Empty page from Reddit for {src_label} — stopping pagination")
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
            logger.info(f"  Source complete: {src_label} → {source_count} posts from this source")

        total = len(existing_urls)
        logger.info(f"Discovery finished: {total} total unique posts across {len(sources)} sources")
        if total < (max_posts_per_search or 9999) * len(sources):
            logger.info("  TIP: If fewer results than expected, Reddit's search index is limited. "
                        "Try: different search_sort (e.g. 'new'), search_time_filter='all', "
                        "or add more subreddits/queries to broaden coverage.")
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

    @staticmethod
    def _collect_more_ids(children: list) -> list[str]:
        """Recursively collect all comment IDs from 'more' stubs in a comment tree."""
        more_ids = []
        for child in children:
            if child.get("kind") == "more":
                ids = child.get("data", {}).get("children", [])
                if ids:
                    more_ids.extend(ids)
            elif child.get("kind") == "t1":
                replies = child.get("data", {}).get("replies")
                if isinstance(replies, dict):
                    reply_children = replies.get("data", {}).get("children", [])
                    more_ids.extend(RedditScraper._collect_more_ids(reply_children))
        return more_ids

    def _expand_more_comments(self, link_id: str, more_ids: list[str],
                              max_iterations: int = 20,
                              batch_size: int = 100) -> list[ScrapedComment]:
        """Iteratively expand 'more' comment stubs via /api/morechildren.

        Fetches comment IDs in batches. If the response contains additional
        'more' stubs, those are queued for subsequent iterations until all
        reachable comments are fetched.

        Returns a flat list of ScrapedComment objects.
        """
        expanded = []
        pending_ids = list(more_ids)
        seen_ids = set()  # avoid re-fetching same IDs

        for iteration in range(max_iterations):
            if not pending_ids:
                break
            # De-dup against already-seen
            pending_ids = [cid for cid in pending_ids if cid not in seen_ids]
            if not pending_ids:
                break
            seen_ids.update(pending_ids)

            new_more_ids = []
            total_batches = (len(pending_ids) + batch_size - 1) // batch_size
            iter_count = 0

            for batch_num in range(total_batches):
                self._check_cancelled()
                batch = pending_ids[batch_num * batch_size:(batch_num + 1) * batch_size]
                try:
                    resp = self._get(
                        "https://www.reddit.com/api/morechildren.json",
                        params={
                            "api_type": "json",
                            "link_id": link_id,
                            "children": ",".join(batch),
                            "raw_json": 1,
                            "limit_children": "false",
                        },
                    )
                    mdata = resp.json()
                    things = mdata.get("json", {}).get("data", {}).get("things", [])
                    for thing in things:
                        if thing.get("kind") == "t1":
                            cdata = thing.get("data", {})
                            expanded.append(ScrapedComment(
                                comment_id=cdata.get("id", ""),
                                parent_id=cdata.get("parent_id", ""),
                                author=cdata.get("author", ""),
                                body=cdata.get("body", ""),
                                score=cdata.get("score", 0),
                                depth=cdata.get("depth", 0),
                                created_date=datetime.fromtimestamp(
                                    cdata.get("created_utc", 0), tz=timezone.utc
                                ) if cdata.get("created_utc") else None,
                            ))
                            iter_count += 1
                        elif thing.get("kind") == "more":
                            sub_ids = thing.get("data", {}).get("children", [])
                            if sub_ids:
                                new_more_ids.extend(sub_ids)
                except CancelledError:
                    raise
                except Exception as e:
                    logger.warning(f"morechildren batch failed: {e}")

            logger.debug(f"morechildren iteration {iteration + 1}: "
                         f"{iter_count} comments, {len(new_more_ids)} new stubs")
            pending_ids = new_more_ids

        return expanded

    def preview_threads(self, job_id: str, max_comments: int = 10,
                        project_id: int = None, fetch_top_n: int = 0,
                        fetch_full: bool = False,
                        **kwargs) -> int:
        """
        Fetch each discovered thread and write results to fetched.jsonl.
        Discovered.jsonl is read-only — never mutated by this phase.

        If all comments fit in the response (no 'more' nodes), the thread is
        marked ``full_fetched=True`` so the scrape phase can skip it.

        fetch_top_n: if > 0, only fetch the top N discovered items by score.
        fetch_full: if True, use no limit at all.  Otherwise limit=500.
        """
        sdir = staging_path(job_id, project_id)
        discovered_file = sdir / "discovered.jsonl"
        fetched_file = sdir / "fetched.jsonl"

        discovered = read_jsonl(discovered_file)
        if not discovered:
            return 0

        # Already-fetched URLs (resume from previous runs)
        existing_fetched = read_jsonl(fetched_file) if fetched_file.exists() else []
        fetched_urls = {it["url"] for it in existing_fetched}
        already_done = len(existing_fetched)

        # Legacy support: if fetched.jsonl doesn't exist, check for inline
        # fetch data in discovered.jsonl (old pipeline format where fetch
        # mutated discovered items in-place). Seed fetched.jsonl from them
        # so we don't re-download 19k+ threads.
        if not fetched_file.exists() or already_done == 0:
            legacy_fetched = [it for it in discovered
                              if it.get("preview_fetched") or it.get("body") or it.get("comments")]
            if legacy_fetched and len(legacy_fetched) > already_done:
                logger.info(f"Migrating {len(legacy_fetched)} legacy inline-fetched items "
                            f"to fetched.jsonl for resume support...")
                for item in legacy_fetched:
                    if item["url"] not in fetched_urls:
                        append_jsonl(fetched_file, item)
                        fetched_urls.add(item["url"])
                already_done = len(fetched_urls)
                # Update manifest so UI reflects correct count
                manifest = read_manifest(job_id, project_id) or {}
                manifest["total_fetched"] = already_done
                write_manifest(job_id, manifest, project_id)
                logger.info(f"Migration complete: {already_done} items in fetched.jsonl")

        # Build pending list — discovered items not yet in fetched.jsonl
        pending = [it for it in discovered if it["url"] not in fetched_urls]

        # When fetch_top_n is set, select only the top-scoring items
        if fetch_top_n and fetch_top_n > 0:
            pending.sort(key=lambda x: x.get("score", 0), reverse=True)
            pending = pending[:fetch_top_n]
            logger.info(f"fetch_top_n={fetch_top_n}: selected {len(pending)} "
                        f"highest-scoring threads to fetch (of {len(discovered)} discovered)")

        total = already_done + len(pending)
        if not pending:
            return already_done

        logger.info(f"Fetching {len(pending)} threads with limit=500 "
                     f"({already_done} already fetched, {self.max_workers} workers)...")

        # Build request specs for _get_many
        requests_spec = []
        for i, item in enumerate(pending):
            json_url = item["url"].rstrip("/") + ".json"
            params = {"raw_json": 1}
            if not fetch_full:
                params["limit"] = 500
            requests_spec.append({"index": i, "url": json_url, "params": params})

        # Thread-safe buffer for new fetched items
        fetched_count = [already_done]
        _buffer = []
        count_lock = threading.Lock()

        def _flush_buffer(buf, done):
            """Append buffered items to fetched.jsonl and update manifest."""
            for item in buf:
                append_jsonl(fetched_file, item)
            manifest = read_manifest(job_id, project_id) or {}
            manifest["total_fetched"] = done
            manifest["fetch_progress"] = f"{done}/{total}"
            write_manifest(job_id, manifest, project_id)

        def on_result(idx, resp, err):
            if err:
                logger.warning(f"Fetch failed for {pending[idx].get('url', '?')}: {err}")
                # Skip — URL stays out of fetched.jsonl, will be retried on next resume
                with count_lock:
                    fetched_count[0] += 1  # count towards progress even if failed
                return

            try:
                data = resp.json()
                enriched = dict(pending[idx])  # copy discovered fields

                if isinstance(data, list) and len(data) >= 1:
                    post_data = data[0]["data"]["children"][0]["data"]
                    enriched["body"] = post_data.get("selftext", "")
                    enriched["snippet"] = (post_data.get("title", "") + " " + post_data.get("selftext", ""))[:500]
                    enriched["author"] = post_data.get("author", "")
                    enriched["score"] = post_data.get("score", enriched.get("score", 0))
                    enriched["source_created_utc"] = post_data.get("created_utc", 0)
                    if post_data.get("created_utc"):
                        enriched["source_created_date"] = datetime.fromtimestamp(
                            post_data["created_utc"], tz=timezone.utc
                        ).isoformat()
                    enriched["source_id"] = post_data.get("id", "")

                    comment_children = data[1]["data"].get("children", []) if len(data) > 1 else []
                    all_comments = self._parse_comment_tree(comment_children)

                    # When fetch_full, expand 'more' stubs so scrape phase can be skipped
                    if fetch_full:
                        more_ids = self._collect_more_ids(comment_children)
                        if more_ids:
                            link_id = "t3_" + post_data.get("id", "")
                            expanded = self._expand_more_comments(link_id, more_ids)
                            if expanded:
                                all_comments.extend(expanded)

                    enriched["comments"] = [c.model_dump(mode="json") for c in all_comments]
                    enriched["num_comments_fetched"] = len(all_comments)
                    enriched["full_fetched"] = True if fetch_full else not self._has_more_comments(comment_children)

                should_flush = False
                to_write = None
                with count_lock:
                    fetched_count[0] += 1
                    _buffer.append(enriched)
                    done = fetched_count[0]
                    if len(_buffer) >= 10 or done == total:
                        to_write = list(_buffer)
                        _buffer.clear()
                        should_flush = True

                if should_flush:
                    _flush_buffer(to_write, done)
                    logger.info(f"Fetched {done}/{total} threads ({done*100//total}%) — saved to disk")

            except Exception as parse_err:
                logger.warning(f"Parse failed for {pending[idx].get('url', '?')}: {parse_err}")
                with count_lock:
                    fetched_count[0] += 1

        try:
            self._get_many(requests_spec, on_result=on_result, desc="threads")
        except Exception:
            with count_lock:
                remaining = list(_buffer)
                _buffer.clear()
                done = fetched_count[0]
            if remaining:
                _flush_buffer(remaining, done)
            logger.info(f"Interrupted — saved {done}/{total} fetched threads to disk")
            raise

        # Final flush
        with count_lock:
            remaining = list(_buffer)
            _buffer.clear()
            done = fetched_count[0]
        if remaining:
            _flush_buffer(remaining, done)

        final_count = len(read_jsonl(fetched_file)) if fetched_file.exists() else 0
        errored = total - final_count
        if errored > 0:
            logger.warning(f"Fetch complete with {errored} failed items (will be retried on next resume)")
        manifest = read_manifest(job_id, project_id) or {}
        manifest["status"] = "fetched"
        manifest["phase"] = "filter"
        manifest["total_fetched"] = final_count
        write_manifest(job_id, manifest, project_id)

        logger.info(f"Fetch complete: {final_count} threads enriched.")
        return final_count

    # -------------------------------------------------------
    # Phase B: Filter (keyword / LLM / combined)
    # -------------------------------------------------------

    @staticmethod
    def _filter_by_keywords(items: list[dict], keywords: list[str]) -> list[dict]:
        """Filter items by keyword matching. Returns result dicts."""
        results = []
        kw_lower = [kw.lower() for kw in keywords if kw.strip()]
        for item in items:
            text = f"{item.get('title', '')} {item.get('body', '')} {item.get('snippet', '')}".lower()
            # Also include top comments text for keyword matching
            for c in item.get("comments", [])[:30]:
                body = c.get("body", "") if isinstance(c, dict) else str(c)
                text += " " + body.lower()
            matches = [kw for kw in kw_lower if kw in text]
            results.append({
                "keep": len(matches) > 0,
                "confidence": 1.0 if matches else 0.0,
                "method": "keyword",
                "reason": f"Matched: {', '.join(matches)}" if matches else "No keyword matches",
                "keyword_matches": matches,
            })
        return results

    @staticmethod
    def _filter_by_llm(items: list[dict], relevance_prompt: str,
                       extra_topics: list[str] | None, threshold: float) -> list[dict]:
        """Filter items using LLM. Returns result dicts with confidence scores."""
        from ..llm.gpt_config import azure_api_nano
        from ..llm.gpt_tools import get_client, parallel_run_gpt, parse_json_string

        client = get_client(azure_api_nano)
        model = azure_api_nano["deployment"]

        if relevance_prompt:
            system_prompt = relevance_prompt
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

        messages_list = []
        for item in items:
            user_parts = [f"Title: {item.get('title', '')}"]
            if item.get("body"):
                user_parts.append(f"Body: {item['body']}")
            elif item.get("snippet"):
                user_parts.append(f"Snippet: {item['snippet']}")
            comments = item.get("comments", [])
            if comments:
                cmt_lines = []
                for c in comments[:30]:
                    body = c.get("body", "") if isinstance(c, dict) else str(c)
                    if body:
                        cmt_lines.append(f"- {body}")
                if cmt_lines:
                    user_parts.append(f"Comments ({len(cmt_lines)}):\n" + "\n".join(cmt_lines))
            messages_list.append([
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": "\n".join(user_parts)}
            ])

        raw_results = parallel_run_gpt(
            client=client, model_name=model, messages_list=messages_list,
            response_type="json", max_tokens=150, max_workers=8
        )

        results = []
        for item, result in zip(items, raw_results):
            try:
                parsed = parse_json_string(result) if isinstance(result, str) else result
                is_relevant = parsed.get("relevant", False) if isinstance(parsed, dict) else False
                score = float(parsed.get("score", 0.0)) if isinstance(parsed, dict) else 0.0
                reason = parsed.get("reason", "") if isinstance(parsed, dict) else ""
            except Exception:
                is_relevant = False
                score = 0.0
                reason = "parse_error"

            results.append({
                "keep": is_relevant and score >= threshold,
                "confidence": score,
                "method": "llm",
                "reason": reason,
                "keyword_matches": [],
            })
        return results

    def _filter_combined(self, items: list[dict], keywords: list[str],
                         relevance_prompt: str, extra_topics: list[str] | None,
                         threshold: float) -> list[dict]:
        """Combined filter: keyword pre-filter then LLM on matches."""
        kw_results = self._filter_by_keywords(items, keywords)

        # Items that matched keywords get LLM scoring
        kw_matched_indices = [i for i, r in enumerate(kw_results) if r["keep"]]
        kw_matched_items = [items[i] for i in kw_matched_indices]

        if kw_matched_items:
            llm_results = self._filter_by_llm(kw_matched_items, relevance_prompt,
                                              extra_topics, threshold)
        else:
            llm_results = []

        final = []
        llm_idx = 0
        for i, item in enumerate(items):
            kw = kw_results[i]
            if i in kw_matched_indices:
                llm = llm_results[llm_idx]
                llm_idx += 1
                final.append({
                    "keep": llm["keep"],
                    "confidence": llm["confidence"],
                    "method": "combined",
                    "reason": llm["reason"],
                    "keyword_matches": kw["keyword_matches"],
                })
            else:
                final.append({
                    "keep": False,
                    "confidence": 0.0,
                    "method": "combined",
                    "reason": "No keyword matches",
                    "keyword_matches": [],
                })
        return final

    def filter_relevant(self, job_id: str, project_id: int,
                        relevance_prompt: str = "", threshold: float = 0.5,
                        extra_topics: list[str] = None,
                        filter_mode: str = "llm",
                        filter_keywords: list[str] = None,
                        fresh: bool = False,
                        **kwargs) -> int:
        """
        Filter fetched threads. Reads fetched.jsonl, writes filter_index.jsonl.
        filter_mode: 'keyword', 'llm', or 'combined'.
        fresh: if True, archive current index and start from scratch.
        Each entry has: url, title, keep, confidence, method, reason, keyword_matches.
        """
        sdir = staging_path(job_id, project_id)
        fetched_file = sdir / "fetched.jsonl"
        index_file = sdir / "filter_index.jsonl"
        meta_file = sdir / "filter_index.meta.json"

        manifest = read_manifest(job_id, project_id)
        fetched = read_jsonl(fetched_file)

        # --- Fresh mode: archive current index before starting over ---
        if fresh and index_file.exists():
            self._archive_filter_index(sdir)

        # Build filter settings metadata
        filter_meta = {
            "mode": filter_mode,
            "threshold": threshold,
            "keywords": filter_keywords or [],
            "prompt": relevance_prompt[:500] if relevance_prompt else "",
            "topics": extra_topics or [],
            "started_at": datetime.now(timezone.utc).isoformat(),
        }

        # Already-filtered URLs (resume support — empty set if fresh)
        existing_index = read_jsonl(index_file) if index_file.exists() else []
        already_filtered = {r["url"] for r in existing_index}
        to_filter = [f for f in fetched if f["url"] not in already_filtered]

        if not to_filter:
            filter_meta["completed_at"] = datetime.now(timezone.utc).isoformat()
            filter_meta["total_items"] = len(existing_index)
            filter_meta["total_kept"] = sum(1 for r in existing_index if r.get("keep"))
            self._write_filter_meta(meta_file, filter_meta)
            manifest["status"] = "filtered"
            manifest["phase"] = "scrape"
            write_manifest(job_id, manifest, project_id)
            return filter_meta["total_kept"]

        logger.info(f"Filtering {len(to_filter)} threads (mode={filter_mode}, "
                     f"{len(already_filtered)} already filtered)...")

        if filter_mode == "keyword":
            results = self._filter_by_keywords(to_filter, filter_keywords or [])
        elif filter_mode == "combined":
            results = self._filter_combined(to_filter, filter_keywords or [],
                                            relevance_prompt, extra_topics, threshold)
        else:  # default: llm
            results = self._filter_by_llm(to_filter, relevance_prompt,
                                          extra_topics, threshold)

        relevant_count = 0
        for item, result in zip(to_filter, results):
            entry = {
                "url": item["url"],
                "title": item.get("title", ""),
                "snippet": item.get("snippet", ""),
                "keep": result["keep"],
                "confidence": result["confidence"],
                "method": result["method"],
                "reason": result.get("reason", ""),
                "keyword_matches": result.get("keyword_matches", []),
            }
            append_jsonl(index_file, entry)
            if result["keep"]:
                relevant_count += 1

        # Recount total kept including previously filtered
        all_index = read_jsonl(index_file)
        total_kept = sum(1 for r in all_index if r.get("keep"))

        # Write metadata
        filter_meta["completed_at"] = datetime.now(timezone.utc).isoformat()
        filter_meta["total_items"] = len(all_index)
        filter_meta["total_kept"] = total_kept
        self._write_filter_meta(meta_file, filter_meta)

        manifest["status"] = "filtered"
        manifest["phase"] = "scrape"
        manifest["total_relevant"] = total_kept
        write_manifest(job_id, manifest, project_id)
        logger.info(f"Filter complete: {total_kept} relevant threads "
                     f"(mode={filter_mode}, threshold={threshold})")
        return total_kept

    @staticmethod
    def _write_filter_meta(meta_file, meta: dict):
        """Write filter run metadata to JSON file."""
        meta_file.parent.mkdir(parents=True, exist_ok=True)
        meta_file.write_text(json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")

    @staticmethod
    def _archive_filter_index(sdir):
        """Archive the current filter_index.jsonl + meta into filter_archive/."""
        import shutil
        index_file = sdir / "filter_index.jsonl"
        meta_file = sdir / "filter_index.meta.json"
        if not index_file.exists():
            return None

        archive_dir = sdir / "filter_archive"
        archive_dir.mkdir(parents=True, exist_ok=True)

        run_id = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
        # Avoid collision
        dest = archive_dir / f"{run_id}.jsonl"
        suffix = 1
        while dest.exists():
            dest = archive_dir / f"{run_id}_{suffix}.jsonl"
            suffix += 1
        run_id = dest.stem  # update if suffix was added

        shutil.copy2(index_file, dest)
        if meta_file.exists():
            shutil.copy2(meta_file, archive_dir / f"{run_id}.meta.json")

        # Remove active index so fresh run starts clean
        index_file.unlink()
        if meta_file.exists():
            meta_file.unlink()

        logger.info(f"Archived filter index as {run_id}")
        return run_id

    # -------------------------------------------------------
    # Phase C: Scrape (incremental comments for incomplete threads)
    # -------------------------------------------------------
    def scrape_full(self, job_id: str, project_id: int = None, **kwargs) -> int:
        """Re-fetch threads that were not fully obtained during fetch phase.
        Only downloads incremental comments for threads with full_fetched=False.
        Writes results to scraped.jsonl. Does NOT write to DB (that's combine's job)."""

        sdir = staging_path(job_id, project_id)
        index_file = sdir / "filter_index.jsonl"
        fetched_file = sdir / "fetched.jsonl"
        scraped_file = sdir / "scraped.jsonl"

        manifest = read_manifest(job_id, project_id)
        index = read_jsonl(index_file) if index_file.exists() else []
        fetched = read_jsonl(fetched_file) if fetched_file.exists() else []

        # Build URL -> fetched item map
        fetched_map = {it["url"]: it for it in fetched}

        # Items that passed filter (keep=True or user_override=True)
        kept_urls = set()
        for entry in index:
            if entry.get("user_override") is True or entry.get("keep"):
                kept_urls.add(entry["url"])

        # Already-scraped URLs
        existing_scraped = read_jsonl(scraped_file) if scraped_file.exists() else []
        scraped_urls = {it["url"] for it in existing_scraped}

        # Find threads that need incremental comment fetch (kept + not full_fetched + not already scraped)
        needs_scrape = []
        for url in kept_urls:
            if url in scraped_urls:
                continue
            ft = fetched_map.get(url)
            if ft and not ft.get("full_fetched"):
                needs_scrape.append(ft)

        already_count = len(existing_scraped)
        total_kept = len(kept_urls)

        if not needs_scrape:
            manifest["status"] = "scraped"
            manifest["phase"] = "combine"
            manifest["total_scraped"] = total_kept
            write_manifest(job_id, manifest, project_id)
            logger.info(f"No threads need incremental scrape ({total_kept} kept, "
                        f"{total_kept - len([u for u in kept_urls if not fetched_map.get(u, {}).get('full_fetched')])} already full)")
            return total_kept

        logger.info(f"Scraping incremental comments for {len(needs_scrape)} threads "
                     f"({already_count} already scraped, {self.max_workers} workers)...")

        # Build requests (limit=500 to maximize initial comments)
        requests_spec = []
        for i, item in enumerate(needs_scrape):
            json_url = item["url"].rstrip("/") + ".json"
            requests_spec.append({"index": i, "url": json_url, "params": {"raw_json": 1, "limit": 500}})

        # Thread-safe collection
        scrape_count = [already_count]
        _buffer = []
        count_lock = threading.Lock()

        def _flush_buffer(buf, done):
            for item in buf:
                append_jsonl(scraped_file, item)
            manifest_upd = read_manifest(job_id, project_id) or {}
            manifest_upd["total_scraped"] = done + (total_kept - len(needs_scrape))
            write_manifest(job_id, manifest_upd, project_id)

        def on_result(idx, resp, err):
            if err:
                logger.error(f"Failed to scrape {needs_scrape[idx]['url']}: {err}")
                with count_lock:
                    scrape_count[0] += 1
                return
            try:
                data = resp.json()
                if not isinstance(data, list) or len(data) < 1:
                    with count_lock:
                        scrape_count[0] += 1
                    return
                post_data = data[0]["data"]["children"][0]["data"]
                comment_children = data[1]["data"].get("children", []) if len(data) > 1 else []
                all_comments = self._parse_comment_tree(comment_children)

                # Expand 'more' comment stubs via /api/morechildren
                more_ids = self._collect_more_ids(comment_children)
                if more_ids:
                    link_id = "t3_" + post_data.get("id", "")
                    expanded = self._expand_more_comments(link_id, more_ids)
                    if expanded:
                        logger.debug(f"Expanded {len(expanded)} additional comments "
                                     f"for {needs_scrape[idx]['url']}")
                        all_comments.extend(expanded)

                scraped_item = {
                    "url": needs_scrape[idx]["url"],
                    "source_id": post_data.get("id", needs_scrape[idx].get("source_id", "")),
                    "body": post_data.get("selftext", ""),
                    "comments": [c.model_dump(mode="json") for c in all_comments],
                    "num_comments_fetched": len(all_comments),
                    "full_fetched": True,  # we've expanded all reachable stubs
                }

                should_flush = False
                to_write = None
                with count_lock:
                    _buffer.append(scraped_item)
                    scrape_count[0] += 1
                    if len(_buffer) >= 10 or scrape_count[0] == already_count + len(needs_scrape):
                        to_write = list(_buffer)
                        _buffer.clear()
                        should_flush = True

                if should_flush:
                    _flush_buffer(to_write, scrape_count[0])
                    logger.info(f"Scrape progress: {scrape_count[0]}/{already_count + len(needs_scrape)}")

            except Exception as e:
                logger.error(f"Parse failed for {needs_scrape[idx]['url']}: {e}")
                with count_lock:
                    scrape_count[0] += 1

        try:
            self._get_many(requests_spec, on_result=on_result, desc="threads")
        except Exception:
            with count_lock:
                remaining = list(_buffer)
                _buffer.clear()
            if remaining:
                _flush_buffer(remaining, scrape_count[0])
            logger.info(f"Scrape interrupted — saved progress")
            raise

        # Final flush
        with count_lock:
            remaining = list(_buffer)
            _buffer.clear()
        if remaining:
            _flush_buffer(remaining, scrape_count[0])

        manifest["status"] = "scraped"
        manifest["phase"] = "combine"
        manifest["total_scraped"] = total_kept
        write_manifest(job_id, manifest, project_id)
        logger.info(f"Scrape complete: {len(needs_scrape)} threads re-fetched for full comments.")
        return total_kept

    # -------------------------------------------------------
    # Phase D: Combine (merge all data → raw files + DB)
    # -------------------------------------------------------
    def combine(self, job_id: str, project_id: int = None,
                confidence_threshold: float = 0.5,
                subreddit_allowlist: list[str] = None,
                subreddit_blocklist: list[str] = None,
                market_keywords: list[str] = None,
                require_market_signal: bool = False,
                **kwargs) -> int:
        """Final combine step: merge filtered+fetched+scraped data into
        raw output files and the RawPost database table.

        confidence_threshold: items with confidence < threshold (and no
        user_override=True) are excluded from the final output.
        """
        from ..db.models import get_session, RawPost

        market_filter = _build_market_filter(
            subreddit_allowlist=subreddit_allowlist,
            subreddit_blocklist=subreddit_blocklist,
            market_keywords=market_keywords,
            require_market_signal=require_market_signal,
            kwargs=kwargs,
        )

        sdir = staging_path(job_id, project_id)
        index_file = sdir / "filter_index.jsonl"
        fetched_file = sdir / "fetched.jsonl"
        scraped_file = sdir / "scraped.jsonl"

        manifest = read_manifest(job_id, project_id)
        index = read_jsonl(index_file) if index_file.exists() else []
        fetched = read_jsonl(fetched_file) if fetched_file.exists() else []
        scraped = read_jsonl(scraped_file) if scraped_file.exists() else []

        fetched_map = {it["url"]: it for it in fetched}
        scraped_map = {it["url"]: it for it in scraped}

        # Apply threshold + user overrides to determine final kept items
        kept_urls = set()
        for entry in index:
            override = entry.get("user_override")
            if override is True:
                kept_urls.add(entry["url"])
            elif override is False:
                continue
            elif entry.get("keep") and entry.get("confidence", 0) >= confidence_threshold:
                kept_urls.add(entry["url"])

        logger.info(f"Combining {len(kept_urls)} items into DB + raw files "
                     f"(threshold={confidence_threshold})...")

        session = get_session()
        count = 0
        batch = 0
        total_to_combine = len(kept_urls)

        for url in kept_urls:
            ft = fetched_map.get(url)
            if not ft:
                continue

            passes, reason = _passes_market_filter(ft, market_filter)
            if not passes:
                logger.info("Skipping filtered Reddit result during combine: %s (%s)", url, reason)
                continue

            # Merge comments from fetched + scraped (union by comment_id, no duplicates)
            sc = scraped_map.get(url)
            comments_by_id = {}
            for c in ft.get("comments", []):
                cid = c.get("comment_id", "")
                if cid:
                    comments_by_id[cid] = c
            if sc:
                for c in sc.get("comments", []):
                    cid = c.get("comment_id", "")
                    if cid:
                        comments_by_id[cid] = c  # scraped version preferred
            comments_data = list(comments_by_id.values())
            is_full = (sc and sc.get("full_fetched")) or ft.get("full_fetched")

            sub = ft.get("subreddit", "unknown")
            source_id = ft.get("source_id", "")
            dest = raw_path("reddit", "thread", source_id or sub, project_id=project_id)

            # Build ScrapedPost
            comments = []
            for c in comments_data:
                comments.append(ScrapedComment(**c))

            created = None
            if ft.get("source_created_utc"):
                try:
                    created = datetime.fromtimestamp(ft["source_created_utc"], tz=timezone.utc)
                except (ValueError, TypeError, OSError):
                    pass
            elif ft.get("source_created_date"):
                try:
                    created = datetime.fromisoformat(str(ft["source_created_date"]))
                except (ValueError, TypeError):
                    pass

            post = ScrapedPost(
                source_type="reddit", source_url=url, source_id=source_id,
                scrape_status="full" if is_full else "partial",
                title=ft.get("title", ""),
                body=(sc.get("body") if sc and sc.get("body") else ft.get("body", "")),
                snippet=ft.get("snippet", ""),
                author=ft.get("author", ""),
                score=ft.get("score", 0),
                num_comments=ft.get("num_comments", 0),
                subreddit=sub, source_created_date=created,
                comments=comments,
            )
            append_jsonl(dest / "posts.jsonl", post.model_dump(mode="json"))

            try:
                existing = session.query(RawPost).filter_by(source_url=url).first()
                if existing:
                    existing.scrape_job_id = job_id
                    existing.source_type = post.source_type
                    existing.scrape_status = post.scrape_status
                    existing.file_path = str(dest / "posts.jsonl")
                    existing.title = post.title
                    existing.snippet = post.snippet
                    existing.author = post.author
                    existing.source_created_date = created
                    existing.score = post.score
                    existing.num_comments = post.num_comments
                    existing.subreddit = sub
                else:
                    db_post = RawPost(
                        scrape_job_id=job_id, source_type="reddit",
                        source_url=url, scrape_status=post.scrape_status,
                        file_path=str(dest / "posts.jsonl"),
                        title=post.title, snippet=post.snippet,
                        author=post.author, source_created_date=created,
                        score=post.score, num_comments=post.num_comments,
                        subreddit=sub,
                    )
                    session.add(db_post)

                count += 1
                batch += 1
                if batch >= 10:
                    session.commit()
                    batch = 0
                if count % 500 == 0:
                    logger.info(f"Combine progress: {count}/{total_to_combine} "
                                f"({count*100//total_to_combine}%)")
            except Exception as e:
                logger.error(f"DB write failed for {url}: {e}")

        if batch > 0:
            session.commit()
        session.close()

        manifest["status"] = "done"
        manifest["phase"] = "done"
        manifest["total_combined"] = count
        write_manifest(job_id, manifest, project_id)
        logger.info(f"Combine complete: {count} posts written to DB + raw files.")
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
