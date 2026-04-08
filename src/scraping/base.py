"""
Base scraper interface and shared utilities.
All scrapers implement the same 3-phase pattern.
"""
import time
import random
import logging
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
import requests
import urllib3
from abc import ABC, abstractmethod

urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)

logger = logging.getLogger(__name__)

# Rotating User-Agent pool to reduce fingerprinting / throttling
USER_AGENTS = [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4.1 Safari/605.1.15",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:126.0) Gecko/20100101 Firefox/126.0",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:126.0) Gecko/20100101 Firefox/126.0",
    "Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:126.0) Gecko/20100101 Firefox/126.0",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36 Edg/125.0.0.0",
]

DEFAULT_HEADERS = {
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
}

# Global cancel events: job_id -> threading.Event (set = cancelled)
_cancel_events: dict[str, threading.Event] = {}


def cancel_job(job_id: str):
    """Signal cancellation for a running job."""
    evt = _cancel_events.get(job_id)
    if evt:
        evt.set()
        logger.info(f"Cancel signal sent for job {job_id}")


def get_cancel_event(job_id: str) -> threading.Event:
    """Get or create a cancel event for a job."""
    if job_id not in _cancel_events:
        _cancel_events[job_id] = threading.Event()
    return _cancel_events[job_id]


def clear_cancel_event(job_id: str):
    """Remove the cancel event for a finished job."""
    _cancel_events.pop(job_id, None)


class CancelledError(Exception):
    """Raised when a job is cancelled."""
    pass


class BaseScraper(ABC):
    """
    Base class for all scrapers. Implements the 3-phase pattern:
      Phase A: discover() — find links/posts to potentially scrape
      Phase B: filter() — LLM relevance filtering
      Phase C: scrape() — full content extraction for relevant items
    """

    def __init__(self, rate_limit_seconds: float = 2.0, max_workers: int = 1,
                 cancel_event: threading.Event = None):
        self.rate_limit_seconds = rate_limit_seconds
        self.max_workers = max(1, max_workers)
        self.cancel_event = cancel_event
        self.session = requests.Session()
        self.session.headers.update(DEFAULT_HEADERS)
        self.session.headers["User-Agent"] = random.choice(USER_AGENTS)
        self.session.verify = False
        self._rate_lock = threading.Lock()
        self._last_request_time = 0.0

    def _check_cancelled(self):
        """Raise CancelledError if the job has been cancelled."""
        if self.cancel_event and self.cancel_event.is_set():
            raise CancelledError("Job cancelled by user")

    def _rate_limit(self):
        """Thread-safe rate limiter — serializes all workers through a single gate."""
        with self._rate_lock:
            self._check_cancelled()
            now = time.monotonic()
            # Always enforce full rate_limit_seconds between requests (plus small jitter)
            min_gap = self.rate_limit_seconds + random.uniform(0.1, 0.5)
            elapsed = now - self._last_request_time
            if elapsed < min_gap:
                time.sleep(min_gap - elapsed)
            self._last_request_time = time.monotonic()

    def _make_session(self) -> requests.Session:
        """Create a new session for use in a worker thread."""
        s = requests.Session()
        s.headers.update(DEFAULT_HEADERS)
        s.headers["User-Agent"] = random.choice(USER_AGENTS)
        s.verify = False
        return s

    def _get(self, url: str, **kwargs) -> requests.Response:
        """HTTP GET with rate limiting, retry, and UA rotation."""
        max_retries = 4
        session = kwargs.pop("_session", self.session)
        for attempt in range(max_retries):
            try:
                self._rate_limit()
                # Rotate UA on retries
                if attempt > 0:
                    session.headers["User-Agent"] = random.choice(USER_AGENTS)
                resp = session.get(url, timeout=30, **kwargs)
                if resp.status_code == 429:
                    wait = (attempt + 1) * 15 + random.uniform(5, 15)
                    logger.warning(f"Rate limited (429). Waiting {wait:.0f}s before retry {attempt+1}...")
                    time.sleep(wait)
                    continue
                if resp.status_code == 403:
                    wait = (attempt + 1) * 10 + random.uniform(5, 10)
                    logger.warning(f"Forbidden (403) for {url}. Rotating UA, retry in {wait:.0f}s...")
                    session.headers["User-Agent"] = random.choice(USER_AGENTS)
                    time.sleep(wait)
                    continue
                resp.raise_for_status()
                return resp
            except CancelledError:
                raise
            except requests.RequestException as e:
                if attempt == max_retries - 1:
                    logger.error(f"Failed to fetch {url} after {max_retries} attempts: {e}")
                    raise
                wait = (attempt + 1) * 5 + random.uniform(0, 3)
                logger.warning(f"Request failed (attempt {attempt + 1}): {e}. Retrying in {wait:.0f}s...")
                time.sleep(wait)

    def _get_many(self, requests_spec: list[dict], on_result=None, desc: str = "items") -> list:
        """
        Fetch many URLs concurrently using a thread pool.
        Workers are serialized through the rate limiter so only one request
        is in-flight at a time, but workers pipeline the parsing/callback work.
        """
        results = []
        total = len(requests_spec)
        workers = min(self.max_workers, total) if total > 0 else 1

        if workers <= 1:
            for spec in requests_spec:
                self._check_cancelled()
                idx = spec.get("index", 0)
                url = spec["url"]
                kwargs = {k: v for k, v in spec.items() if k not in ("url", "index")}
                try:
                    resp = self._get(url, **kwargs)
                    results.append((idx, resp, None))
                    if on_result:
                        on_result(idx, resp, None)
                except CancelledError:
                    raise
                except Exception as e:
                    results.append((idx, None, e))
                    if on_result:
                        on_result(idx, None, e)
            return results

        logger.info(f"Fetching {total} {desc} with {workers} concurrent workers...")

        def _fetch(spec):
            self._check_cancelled()
            idx = spec.get("index", 0)
            url = spec["url"]
            kwargs = {k: v for k, v in spec.items() if k not in ("url", "index")}
            sess = self._make_session()
            kwargs["_session"] = sess
            try:
                resp = self._get(url, **kwargs)
                return (idx, resp, None)
            except CancelledError:
                raise
            except Exception as e:
                return (idx, None, e)

        with ThreadPoolExecutor(max_workers=workers) as pool:
            futures = {pool.submit(_fetch, spec): spec for spec in requests_spec}
            try:
                for future in as_completed(futures):
                    self._check_cancelled()
                    idx, resp, err = future.result()
                    results.append((idx, resp, err))
                    if on_result:
                        on_result(idx, resp, err)
            except CancelledError:
                # Cancel remaining futures
                for f in futures:
                    f.cancel()
                raise

        return results

    @abstractmethod
    def discover(self, job_id: str, **kwargs) -> int:
        ...

    @abstractmethod
    def filter_relevant(self, job_id: str, project_id: int, **kwargs) -> int:
        ...

    @abstractmethod
    def scrape_full(self, job_id: str, **kwargs) -> int:
        ...
