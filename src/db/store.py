"""
Raw data filesystem store.
Manages JSONL files organized by source location under data/raw/.
"""
import os
import json
import hashlib
import logging
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

_store_logger = logging.getLogger(__name__)

DATA_DIR = Path(__file__).parent.parent.parent / "data"
RAW_DIR = DATA_DIR / "raw"
STAGING_DIR = DATA_DIR / "staging"
PROJECTS_DIR = DATA_DIR / "projects"


def ensure_dirs():
    """Create data directory structure if missing."""
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    STAGING_DIR.mkdir(parents=True, exist_ok=True)
    PROJECTS_DIR.mkdir(parents=True, exist_ok=True)


def project_dir(project_id: int) -> Path:
    """Get the root directory for a project's isolated data."""
    p = PROJECTS_DIR / str(project_id)
    p.mkdir(parents=True, exist_ok=True)
    return p


def raw_path(source_type: str, source_subtype: str, identifier: str,
             project_id: int = None) -> Path:
    """Get the directory for a specific source location.
    When project_id is provided, data goes into the project's isolated directory."""
    if project_id:
        p = project_dir(project_id) / "raw" / source_type / source_subtype / _safe_filename(identifier)
    else:
        p = RAW_DIR / source_type / source_subtype / _safe_filename(identifier)
    p.mkdir(parents=True, exist_ok=True)
    return p


def staging_path(job_id: str, project_id: int = None) -> Path:
    """Get the staging directory for a scrape job.
    When project_id is provided, stages into the project's isolated directory."""
    if project_id:
        p = project_dir(project_id) / "staging" / job_id
    else:
        p = STAGING_DIR / job_id
    p.mkdir(parents=True, exist_ok=True)
    return p


def _safe_filename(s: str) -> str:
    """Sanitize a string for use as a directory/file name."""
    return "".join(c if c.isalnum() or c in "-_." else "_" for c in s)[:200]


def append_jsonl(filepath: Path, record: dict):
    """Append a single JSON record to a JSONL file."""
    filepath.parent.mkdir(parents=True, exist_ok=True)
    with open(filepath, "a", encoding="utf-8") as f:
        f.write(json.dumps(record, ensure_ascii=False, default=str) + "\n")
        f.flush()
        os.fsync(f.fileno())


def read_jsonl(filepath: Path, quarantine: bool = True) -> list[dict]:
    """Read all records from a JSONL file, quarantining corrupted lines.

    Corrupt lines are moved to a sibling file named <stem>_corrupted.jsonl
    so they can be inspected later without losing data.
    """
    if not filepath.exists():
        return []
    records = []
    corrupt_lines = []
    with open(filepath, "r", encoding="utf-8") as f:
        for lineno, line in enumerate(f, 1):
            raw = line.rstrip("\n\r")
            stripped = raw.strip()
            if not stripped:
                continue
            try:
                records.append(json.loads(stripped))
            except json.JSONDecodeError:
                corrupt_lines.append(raw)
                _store_logger.warning("read_jsonl: corrupt line %d in %s", lineno, filepath.name)

    if corrupt_lines and quarantine:
        quarantine_path = filepath.with_name(filepath.stem + "_corrupted.jsonl")
        with open(quarantine_path, "a", encoding="utf-8") as qf:
            for raw_line in corrupt_lines:
                qf.write(raw_line + "\n")
            qf.flush()
            os.fsync(qf.fileno())
        _store_logger.warning(
            "read_jsonl: %d corrupt line(s) quarantined to %s (%d valid records kept)",
            len(corrupt_lines), quarantine_path.name, len(records),
        )
    return records


def write_jsonl(filepath: Path, records: list[dict]):
    """Write records to a JSONL file atomically (temp file + rename).

    If the process is interrupted mid-write, the original file is preserved.
    """
    filepath.parent.mkdir(parents=True, exist_ok=True)
    # Write to a temp file in the same directory, then rename (atomic on same filesystem)
    fd, tmp_path = tempfile.mkstemp(dir=filepath.parent, suffix=".tmp", prefix=filepath.stem + "_")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            for record in records:
                f.write(json.dumps(record, ensure_ascii=False, default=str) + "\n")
            f.flush()
            os.fsync(f.fileno())
        # Atomic replace — old file is only removed after new one is in place
        tmp = Path(tmp_path)
        tmp.replace(filepath)
    except BaseException:
        # Clean up temp file on failure; original file is untouched
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        raise


def text_hash(text: str) -> str:
    """SHA256 hash of text for caching."""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


# --- Manifest (staging job state) ---

def read_manifest(job_id: str, project_id: int = None) -> dict:
    """Read the manifest for a staging job."""
    manifest_path = staging_path(job_id, project_id) / "manifest.json"
    if manifest_path.exists():
        with open(manifest_path, "r", encoding="utf-8") as f:
            return json.load(f)
    # Fallback: try the legacy (non-project) path if project_id was given
    if project_id:
        legacy_path = STAGING_DIR / job_id / "manifest.json"
        if legacy_path.exists():
            with open(legacy_path, "r", encoding="utf-8") as f:
                return json.load(f)
    return {}


def write_manifest(job_id: str, manifest: dict, project_id: int = None):
    """Write/update the manifest for a staging job."""
    manifest_path = staging_path(job_id, project_id) / "manifest.json"
    manifest["updated_at"] = datetime.now(timezone.utc).isoformat()
    payload = json.dumps(manifest, indent=2, ensure_ascii=False, default=str)
    last_error = None
    for attempt in range(8):
        try:
            with open(manifest_path, "w", encoding="utf-8") as f:
                f.write(payload)
            return
        except PermissionError as exc:
            last_error = exc
            time.sleep(0.1 * (attempt + 1))
    raise last_error


def reset_staging(job_id: str, project_id: int = None):
    """Reset a staging job by clearing its directory."""
    import shutil
    if project_id:
        p = project_dir(project_id) / "staging" / job_id
    else:
        p = STAGING_DIR / job_id
    if p.exists():
        shutil.rmtree(p)
