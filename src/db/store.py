"""
Raw data filesystem store.
Manages JSONL files organized by source location under data/raw/.
"""
import os
import json
import hashlib
from datetime import datetime, timezone
from pathlib import Path

DATA_DIR = Path(__file__).parent.parent.parent / "data"
RAW_DIR = DATA_DIR / "raw"
STAGING_DIR = DATA_DIR / "staging"


def ensure_dirs():
    """Create data directory structure if missing."""
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    STAGING_DIR.mkdir(parents=True, exist_ok=True)


def raw_path(source_type: str, source_subtype: str, identifier: str) -> Path:
    """Get the directory for a specific source location."""
    p = RAW_DIR / source_type / source_subtype / _safe_filename(identifier)
    p.mkdir(parents=True, exist_ok=True)
    return p


def staging_path(job_id: str) -> Path:
    """Get the staging directory for a scrape job."""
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


def read_jsonl(filepath: Path) -> list[dict]:
    """Read all records from a JSONL file."""
    if not filepath.exists():
        return []
    records = []
    with open(filepath, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                records.append(json.loads(line))
    return records


def write_jsonl(filepath: Path, records: list[dict]):
    """Write records to a JSONL file (overwrite)."""
    filepath.parent.mkdir(parents=True, exist_ok=True)
    with open(filepath, "w", encoding="utf-8") as f:
        for record in records:
            f.write(json.dumps(record, ensure_ascii=False, default=str) + "\n")


def text_hash(text: str) -> str:
    """SHA256 hash of text for caching."""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


# --- Manifest (staging job state) ---

def read_manifest(job_id: str) -> dict:
    """Read the manifest for a staging job."""
    manifest_path = staging_path(job_id) / "manifest.json"
    if manifest_path.exists():
        with open(manifest_path, "r", encoding="utf-8") as f:
            return json.load(f)
    return {}


def write_manifest(job_id: str, manifest: dict):
    """Write/update the manifest for a staging job."""
    manifest_path = staging_path(job_id) / "manifest.json"
    manifest["updated_at"] = datetime.now(timezone.utc).isoformat()
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2, ensure_ascii=False, default=str)


def reset_staging(job_id: str):
    """Reset a staging job by clearing its directory."""
    import shutil
    p = STAGING_DIR / job_id
    if p.exists():
        shutil.rmtree(p)
