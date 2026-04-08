"""One-off migration: add new columns to existing tables."""
from src.db.models import get_engine
from sqlalchemy import text

engine = get_engine()
with engine.connect() as conn:
    for table, col, default in [
        ("projects", "target_aliases", "'[]'"),
        ("projects", "competitor_aliases", "'{}'"),
        ("projects", "scrape_config", "'{}'"),
        ("raw_posts", "scrape_job_id", "NULL"),
    ]:
        try:
            conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col} TEXT DEFAULT {default}"))
            print(f"Added {table}.{col}")
        except Exception as e:
            print(f"{table}.{col}: already exists or error: {e}")
    conn.commit()
print("Migration done.")
