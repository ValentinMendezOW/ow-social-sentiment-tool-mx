"""
SQLAlchemy models for the Social Sentiment Dashboard.
Uses SQLite — portable, zero-config, file-based.
"""
import json
from contextlib import contextmanager
from datetime import datetime, timezone
from sqlalchemy import (
    create_engine, Column, Integer, String, Float, Text, DateTime,
    Boolean, ForeignKey, Index, UniqueConstraint
)
from sqlalchemy.orm import declarative_base, relationship, sessionmaker

Base = declarative_base()


class Project(Base):
    __tablename__ = "projects"

    id = Column(Integer, primary_key=True, autoincrement=True)
    name = Column(String(255), nullable=False, unique=True)
    description = Column(Text, default="")
    target_company = Column(String(255), default="")
    target_aliases = Column(Text, default="[]")  # JSON list of alt names
    # JSON arrays stored as text
    competitors = Column(Text, default="[]")
    competitor_aliases = Column(Text, default="{}")  # JSON {name: [aliases]}
    aspect_categories = Column(Text, default="[]")
    scrape_config = Column(Text, default="{}")  # JSON: default scrape settings (subreddits, queries, sort, etc.)
    analysis_guidance = Column(Text, default="")  # Free-text instructions for LLM analysis
    pipeline_config = Column(Text, default="{}")  # JSON: PipelineConfig for modular analysis
    meta_prompts = Column(Text, default="{}")  # JSON: meta-analysis prompt overrides {type: {slot: text}}
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc),
                        onupdate=lambda: datetime.now(timezone.utc))

    scrape_jobs = relationship("ScrapeJob", back_populates="project", cascade="all, delete-orphan")
    topics = relationship("Topic", back_populates="project", cascade="all, delete-orphan")
    post_analyses = relationship("PostAnalysis", back_populates="project", cascade="all, delete-orphan")
    analysis_runs = relationship("AnalysisRun", back_populates="project", cascade="all, delete-orphan")

    def get_target_aliases(self):
        return json.loads(self.target_aliases) if self.target_aliases else []

    def set_target_aliases(self, value):
        self.target_aliases = json.dumps(value)

    def get_competitors(self):
        return json.loads(self.competitors) if self.competitors else []

    def set_competitors(self, value):
        self.competitors = json.dumps(value)

    def get_competitor_aliases(self):
        return json.loads(self.competitor_aliases) if self.competitor_aliases else {}

    def set_competitor_aliases(self, value):
        self.competitor_aliases = json.dumps(value)

    def get_aspect_categories(self):
        return json.loads(self.aspect_categories) if self.aspect_categories else []

    def set_aspect_categories(self, value):
        self.aspect_categories = json.dumps(value)

    def get_scrape_config(self):
        return json.loads(self.scrape_config) if self.scrape_config else {}

    def set_scrape_config(self, value):
        self.scrape_config = json.dumps(value)


class ScrapeJob(Base):
    __tablename__ = "scrape_jobs"

    id = Column(String(36), primary_key=True)  # UUID
    project_id = Column(Integer, ForeignKey("projects.id"), nullable=True)
    nickname = Column(String(200), default="")  # User-friendly label
    source_type = Column(String(50), nullable=False)  # reddit, twitter, news, csv
    source_subtype = Column(String(50), default="")   # subreddit, search, thread
    source_config = Column(Text, default="{}")  # JSON: query params, subreddit name, etc.
    default_entity = Column(String(200), default="")  # Default target entity (e.g. "Wells Fargo")
    default_geography = Column(String(200), default="")  # Default target geography (e.g. "US", "Mexico")
    status = Column(String(20), default="pending")  # pending, discovering, filtering, scraping, done, failed
    phase = Column(String(20), default="discover")  # discover, filter, scrape
    checkpoint = Column(Text, default="{}")  # JSON: last page, last id, etc.
    total_discovered = Column(Integer, default=0)
    total_relevant = Column(Integer, default=0)
    total_scraped = Column(Integer, default=0)
    error_message = Column(Text, default="")
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc),
                        onupdate=lambda: datetime.now(timezone.utc))

    project = relationship("Project", back_populates="scrape_jobs")
    raw_posts = relationship("RawPost", back_populates="scrape_job")


class RawPost(Base):
    __tablename__ = "raw_posts"

    id = Column(Integer, primary_key=True, autoincrement=True)
    scrape_job_id = Column(String(36), ForeignKey("scrape_jobs.id"), nullable=True)
    source_type = Column(String(50), nullable=False)  # reddit, twitter, news
    source_url = Column(String(2048), nullable=False, unique=True)
    scrape_status = Column(String(20), default="partial")  # partial, full
    file_path = Column(String(1024), default="")  # Relative path within data/raw/
    title = Column(Text, default="")
    snippet = Column(Text, default="")
    author = Column(String(255), default="")
    source_created_date = Column(DateTime, nullable=True)
    score = Column(Integer, default=0)
    num_comments = Column(Integer, default=0)
    subreddit = Column(String(255), default="")
    market = Column(String(255), default="")  # Location/market tag
    metadata_json = Column(Text, default="{}")  # Any extra fields
    scraped_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc),
                        onupdate=lambda: datetime.now(timezone.utc))

    scrape_job = relationship("ScrapeJob", back_populates="raw_posts")
    analyses = relationship("PostAnalysis", back_populates="raw_post", cascade="all, delete-orphan")
    post_topics = relationship("PostTopic", back_populates="raw_post", cascade="all, delete-orphan")
    keywords = relationship("Keyword", back_populates="raw_post", cascade="all, delete-orphan")
    entities = relationship("PostEntity", back_populates="raw_post", cascade="all, delete-orphan")

    __table_args__ = (
        Index("ix_raw_posts_source_type", "source_type"),
        Index("ix_raw_posts_scrape_status", "scrape_status"),
        Index("ix_raw_posts_source_created_date", "source_created_date"),
        Index("ix_raw_posts_subreddit", "subreddit"),
    )


class AnalysisRun(Base):
    """A snapshot of one analysis execution. All results link back here."""
    __tablename__ = "analysis_runs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    project_id = Column(Integer, ForeignKey("projects.id"), nullable=False)
    name = Column(String(255), default="")
    status = Column(String(20), default="pending")  # pending, running, done, failed
    steps = Column(Text, default="[]")  # JSON list of step names
    config_snapshot = Column(Text, default="{}")  # JSON: frozen guidance, aspects, competitors
    topic_snapshot = Column(Text, default="[]")  # JSON: topics + rules used for this run
    error_detail = Column(Text, default="")
    log_file = Column(String(1024), default="")
    has_consolidated_tags = Column(Integer, default=0)  # 1 if tag consolidation has been applied
    has_consolidated_dims = Column(Integer, default=0)  # 1 if dimension name consolidation has been applied
    has_consolidated_entities = Column(Integer, default=0)  # 1 if entity name consolidation has been applied
    data_capabilities = Column(Text, default="{}")  # JSON: cached map of what data types exist for this run
    started_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    completed_at = Column(DateTime, nullable=True)

    project = relationship("Project", back_populates="analysis_runs")
    post_analyses = relationship("PostAnalysis", back_populates="analysis_run", cascade="all, delete-orphan")
    post_topics = relationship("PostTopic", back_populates="analysis_run", cascade="all, delete-orphan")
    keywords = relationship("Keyword", back_populates="analysis_run", cascade="all, delete-orphan")
    post_entities = relationship("PostEntity", back_populates="analysis_run", cascade="all, delete-orphan")

    __table_args__ = (
        Index("ix_analysis_runs_project", "project_id"),
        Index("ix_analysis_runs_status", "status"),
    )

    def get_steps(self):
        return json.loads(self.steps) if self.steps else []

    def set_steps(self, value):
        self.steps = json.dumps(value)

    def get_config_snapshot(self):
        return json.loads(self.config_snapshot) if self.config_snapshot else {}

    def set_config_snapshot(self, value):
        self.config_snapshot = json.dumps(value)


class PostAnalysis(Base):
    __tablename__ = "post_analysis"

    id = Column(Integer, primary_key=True, autoincrement=True)
    raw_post_id = Column(Integer, ForeignKey("raw_posts.id"), nullable=False)
    project_id = Column(Integer, ForeignKey("projects.id"), nullable=False)
    analysis_run_id = Column(Integer, ForeignKey("analysis_runs.id"), nullable=True)
    sentiment_label = Column(String(20), default="")  # positive, negative, neutral, mixed
    sentiment_score = Column(Float, default=0.0)  # -1.0 to 1.0
    language = Column(String(10), default="")
    emotions_json = Column(Text, default="[]")  # JSON array of {name, intensity}
    aspects_json = Column(Text, default="[]")   # JSON array of {category, stance, severity, confidence, rationale}
    impact_score = Column(Float, default=0.0)
    # --- Enhanced fields (Phase 1) ---
    summary = Column(Text, default="")  # One-line LLM summary of the post
    intent = Column(String(30), default="")  # complaint, question, praise, review, comparison, recommendation, discussion, announcement, other
    audience_type = Column(String(30), default="")  # consumer, professional, investor, employee, media, other
    toxicity_score = Column(Float, default=0.0)  # 0.0 to 1.0
    actionability_score = Column(Float, default=0.0)  # 0.0 to 1.0
    entities_json = Column(Text, default="[]")  # JSON array of {name, type, sentiment, sentiment_score, role}
    key_claims_json = Column(Text, default="[]")  # JSON array of {claim, type, verifiable}
    narrative_tags_json = Column(Text, default="[]")  # JSON array of string tags
    analyzed_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    raw_post = relationship("RawPost", back_populates="analyses")
    project = relationship("Project", back_populates="post_analyses")
    analysis_run = relationship("AnalysisRun", back_populates="post_analyses")

    __table_args__ = (
        Index("ix_post_analysis_sentiment", "sentiment_label"),
        Index("ix_post_analysis_project", "project_id"),
        Index("ix_post_analysis_intent", "intent"),
        Index("ix_post_analysis_run", "analysis_run_id"),
    )


class Topic(Base):
    __tablename__ = "topics"

    id = Column(Integer, primary_key=True, autoincrement=True)
    project_id = Column(Integer, ForeignKey("projects.id"), nullable=False)
    name = Column(String(255), nullable=False)
    description = Column(Text, default="")
    group_name = Column(String(255), default="")  # Topic group (for grouping in UI)
    version = Column(Integer, default=1)
    rules_json = Column(Text, default="")  # JSON: AND/OR/NEAR rule expressions
    source = Column(String(20), default="manual")  # manual, llm
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    project = relationship("Project", back_populates="topics")
    post_topics = relationship("PostTopic", back_populates="topic", cascade="all, delete-orphan")

    __table_args__ = (
        Index("ix_topics_project", "project_id"),
    )


class PostTopic(Base):
    __tablename__ = "post_topics"

    id = Column(Integer, primary_key=True, autoincrement=True)
    raw_post_id = Column(Integer, ForeignKey("raw_posts.id"), nullable=False)
    topic_id = Column(Integer, ForeignKey("topics.id"), nullable=False)
    analysis_run_id = Column(Integer, ForeignKey("analysis_runs.id"), nullable=True)
    confidence = Column(Float, default=1.0)
    # --- Enhanced fields (Phase 1) ---
    topic_sentiment = Column(String(20), default="")  # positive, negative, neutral, mixed — sentiment *toward this topic*
    topic_sentiment_score = Column(Float, default=0.0)  # -1.0 to 1.0 per-topic
    rationale = Column(Text, default="")  # Why this topic was assigned

    raw_post = relationship("RawPost", back_populates="post_topics")
    topic = relationship("Topic", back_populates="post_topics")
    analysis_run = relationship("AnalysisRun", back_populates="post_topics")

    __table_args__ = (
        Index("ix_post_topics_run", "analysis_run_id"),
    )


class Keyword(Base):
    __tablename__ = "keywords"

    id = Column(Integer, primary_key=True, autoincrement=True)
    raw_post_id = Column(Integer, ForeignKey("raw_posts.id"), nullable=False)
    analysis_run_id = Column(Integer, ForeignKey("analysis_runs.id"), nullable=True)
    word = Column(String(255), default="")
    phrase = Column(String(512), default="")
    tfidf_score = Column(Float, default=0.0)
    is_phrase = Column(Boolean, default=False)
    sentiment_context = Column(String(20), default="")  # sentiment when this keyword appears

    raw_post = relationship("RawPost", back_populates="keywords")
    analysis_run = relationship("AnalysisRun", back_populates="keywords")

    __table_args__ = (
        Index("ix_keywords_word", "word"),
        Index("ix_keywords_phrase", "phrase"),
        Index("ix_keywords_post", "raw_post_id"),
        Index("ix_keywords_run", "analysis_run_id"),
    )


class PostEntity(Base):
    """Extracted entity mentions per post — enables entity co-mention and competitor tracking."""
    __tablename__ = "post_entities"

    id = Column(Integer, primary_key=True, autoincrement=True)
    raw_post_id = Column(Integer, ForeignKey("raw_posts.id"), nullable=False)
    project_id = Column(Integer, ForeignKey("projects.id"), nullable=False)
    analysis_run_id = Column(Integer, ForeignKey("analysis_runs.id"), nullable=True)
    entity_name = Column(String(255), nullable=False)  # Normalized name
    entity_type = Column(String(50), default="")  # company, person, product, brand, org, other
    sentiment_toward = Column(String(20), default="")  # positive, negative, neutral, mixed
    sentiment_score = Column(Float, default=0.0)  # -1.0 to 1.0
    role = Column(String(50), default="")  # target, competitor, comparison, mentioned
    canonical_name = Column(String(255), default="")  # Consolidated canonical entity name

    raw_post = relationship("RawPost", back_populates="entities")
    analysis_run = relationship("AnalysisRun", back_populates="post_entities")

    __table_args__ = (
        Index("ix_post_entities_name", "entity_name"),
        Index("ix_post_entities_project", "project_id"),
        Index("ix_post_entities_post", "raw_post_id"),
        Index("ix_post_entities_type", "entity_type"),
        Index("ix_post_entities_run", "analysis_run_id"),
    )


class LLMCache(Base):
    __tablename__ = "llm_cache"

    id = Column(Integer, primary_key=True, autoincrement=True)
    text_hash = Column(String(64), nullable=False)  # SHA256 of input text
    model = Column(String(50), nullable=False)
    prompt_hash = Column(String(64), nullable=False)  # SHA256 of system prompt
    response_json = Column(Text, nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    __table_args__ = (
        UniqueConstraint("text_hash", "model", "prompt_hash", name="uq_cache_lookup"),
        Index("ix_cache_lookup", "text_hash", "model", "prompt_hash"),
    )


class ThreadAnalysisResult(Base):
    """Per-thread output from the modular analysis pipeline.
    Each row stores the complete result for one analysis-spec on one thread."""
    __tablename__ = "thread_analysis_results"

    id = Column(Integer, primary_key=True, autoincrement=True)
    analysis_run_id = Column(Integer, ForeignKey("analysis_runs.id"), nullable=False)
    raw_post_id = Column(Integer, default=0)  # RawPost.id for DB mode, 0 for preview mode
    source_url = Column(String(2048), default="")  # thread URL (always populated)
    analysis_spec_id = Column(String(100), nullable=False)  # AnalysisSpec.id
    analysis_type = Column(String(50), nullable=False)       # AnalysisType value
    llm_group_id = Column(Integer, default=0)
    model_used = Column(String(50), default="")
    source_created_date = Column(String(30), default="")     # Original post date (ISO string)
    result_json = Column(Text, default="{}")                 # Full typed result
    error = Column(Text, default="")
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    analysis_run = relationship("AnalysisRun")

    __table_args__ = (
        Index("ix_tar_run", "analysis_run_id"),
        Index("ix_tar_post", "raw_post_id"),
        Index("ix_tar_type", "analysis_type"),
        Index("ix_tar_spec", "analysis_spec_id"),
    )


class TagDefinition(Base):
    """A named tag that can be applied to threads via LLM or keyword matching."""
    __tablename__ = "tag_definitions"

    id = Column(Integer, primary_key=True, autoincrement=True)
    project_id = Column(Integer, ForeignKey("projects.id"), nullable=False)
    name = Column(String(100), nullable=False)
    method = Column(String(20), default="llm")  # "llm", "keyword", "prescreen", "supplemental", "both"
    # For LLM: prompt text.  For keyword: JSON list of keywords/phrases.
    config = Column(Text, default="")
    keyword_config = Column(Text, default="")  # For hybrid modes: keywords/regex list (JSON or comma-separated)
    model = Column(String(50), default="")  # LLM deployment name (populated from gpt_config at runtime)
    data_source = Column(String(20), default="combined")  # "combined" (RawPost DB) or "fetched" (staging JSONL)
    # Thread text parameters
    max_body_chars = Column(Integer, default=3000)
    max_comments = Column(Integer, default=30)
    max_comment_chars = Column(Integer, default=300)
    max_total_chars = Column(Integer, default=9000)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc),
                        onupdate=lambda: datetime.now(timezone.utc))

    project = relationship("Project")
    thread_tags = relationship("ThreadTag", back_populates="tag_definition", cascade="all, delete-orphan")

    __table_args__ = (
        UniqueConstraint("project_id", "name", name="uq_tag_project_name"),
        Index("ix_tagdef_project", "project_id"),
    )


class ThreadTag(Base):
    """A tag applied to a specific thread (RawPost)."""
    __tablename__ = "thread_tags"

    id = Column(Integer, primary_key=True, autoincrement=True)
    raw_post_id = Column(Integer, ForeignKey("raw_posts.id"), nullable=True)  # nullable for fetched-source tags
    tag_definition_id = Column(Integer, ForeignKey("tag_definitions.id"), nullable=False)
    source_url = Column(String(2048), default="")  # used for fetched-source tags (no raw_post_id)
    matched = Column(Boolean, default=False)  # True if thread matches this tag
    score = Column(Float, default=0.0)        # 0, 0.5, or 1
    reason = Column(Text, default="")         # LLM explanation or matched keywords
    reviewed = Column(Boolean, default=False)  # True if a human has reviewed/overridden this tag
    tagged_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    tag_definition = relationship("TagDefinition", back_populates="thread_tags")
    raw_post = relationship("RawPost")

    __table_args__ = (
        UniqueConstraint("raw_post_id", "tag_definition_id", name="uq_thread_tag"),
        Index("ix_threadtag_post", "raw_post_id"),
        Index("ix_threadtag_def", "tag_definition_id"),
        Index("ix_threadtag_matched", "matched"),
    )


class CoMentionChat(Base):
    """Stores AI Q&A history for the Co-Mention page."""
    __tablename__ = "comention_chats"

    id = Column(Integer, primary_key=True, autoincrement=True)
    project_id = Column(Integer, ForeignKey("projects.id"), nullable=False)
    analysis_run_id = Column(Integer, ForeignKey("analysis_runs.id"), nullable=False)
    question = Column(Text, default="")
    filters_json = Column(Text, default="{}")   # {entities, subreddits, topics, level, use_page_filters}
    answer = Column(Text, default="")
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    __table_args__ = (
        Index("ix_comentionchat_project_run", "project_id", "analysis_run_id"),
    )


class CoMentionPairChat(Base):
    """Stores AI Q&A history scoped to a specific entity pair in Co-Mention detail."""
    __tablename__ = "comention_pair_chats"

    id = Column(Integer, primary_key=True, autoincrement=True)
    project_id = Column(Integer, ForeignKey("projects.id"), nullable=False)
    analysis_run_id = Column(Integer, ForeignKey("analysis_runs.id"), nullable=False)
    entity_a = Column(String(255), nullable=False)
    entity_b = Column(String(255), nullable=False)
    question = Column(Text, default="")
    filters_json = Column(Text, default="{}")
    answer = Column(Text, default="")
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    __table_args__ = (
        Index("ix_comentionpairchat_proj_run", "project_id", "analysis_run_id"),
        Index("ix_comentionpairchat_pair", "entity_a", "entity_b"),
    )


class DimensionChat(Base):
    """Stores AI Q&A history for the Dimensions page."""
    __tablename__ = "dimension_chats"

    id = Column(Integer, primary_key=True, autoincrement=True)
    project_id = Column(Integer, ForeignKey("projects.id"), nullable=False)
    analysis_run_id = Column(Integer, ForeignKey("analysis_runs.id"), nullable=False)
    question = Column(Text, default="")
    filters_json = Column(Text, default="{}")
    answer = Column(Text, default="")
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    __table_args__ = (
        Index("ix_dimensionchat_project_run", "project_id", "analysis_run_id"),
    )


class DimensionCellChat(Base):
    """Stores AI Q&A history scoped to a specific dimension × entity cell."""
    __tablename__ = "dimension_cell_chats"

    id = Column(Integer, primary_key=True, autoincrement=True)
    project_id = Column(Integer, ForeignKey("projects.id"), nullable=False)
    analysis_run_id = Column(Integer, ForeignKey("analysis_runs.id"), nullable=False)
    dimension = Column(String(255), nullable=False)
    entity = Column(String(255), nullable=False)
    question = Column(Text, default="")
    filters_json = Column(Text, default="{}")
    answer = Column(Text, default="")
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    __table_args__ = (
        Index("ix_dimcellchat_proj_run", "project_id", "analysis_run_id"),
        Index("ix_dimcellchat_cell", "dimension", "entity"),
    )


class InsightsRun(Base):
    """Stores results of user-driven insight analysis runs (map/refine LLM approach)."""
    __tablename__ = "insights_runs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    analysis_run_id = Column(Integer, ForeignKey("analysis_runs.id"), nullable=False)
    prompt = Column(Text, nullable=False)
    filters_json = Column(Text, default="{}")   # JSON: {subreddits, topics, entities, search_term, source_level, ...}
    schema_json = Column(Text, default="[]")    # JSON: ["intent", "theme", "key_claims"]
    result_json = Column(Text, default="{}")    # JSON: {category: [{insight, posts}]}
    post_count = Column(Integer, default=0)
    model_used = Column(String(50), default="")
    status = Column(String(20), default="done")  # done, failed
    error = Column(Text, default="")
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    analysis_run = relationship("AnalysisRun")

    __table_args__ = (
        Index("ix_insights_runs_ar", "analysis_run_id"),
    )


class ComparisonRun(Base):
    """Stores results of user-driven period/entity comparison runs."""
    __tablename__ = "comparison_runs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    analysis_run_id = Column(Integer, ForeignKey("analysis_runs.id"), nullable=False)
    comparison_type = Column(String(30), default="period")  # period, entity
    prompt = Column(Text, nullable=False)
    filters_json = Column(Text, default="{}")   # JSON: {subreddits, entities, topics, period_a, period_b, ...}
    result_json = Column(Text, default="{}")    # JSON: LLM result
    post_count_a = Column(Integer, default=0)
    post_count_b = Column(Integer, default=0)
    model_used = Column(String(50), default="")
    status = Column(String(20), default="done")  # done, failed
    error = Column(Text, default="")
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    analysis_run = relationship("AnalysisRun")

    __table_args__ = (
        Index("ix_comparison_runs_ar", "analysis_run_id"),
    )


class CoMentionSummary(Base):
    """Persisted AI summaries for co-mention filter combinations."""
    __tablename__ = "comention_summaries"

    id = Column(Integer, primary_key=True, autoincrement=True)
    analysis_run_id = Column(Integer, ForeignKey("analysis_runs.id"), nullable=False)
    project_id = Column(Integer, ForeignKey("projects.id"), nullable=False)
    filters_key = Column(String(500), nullable=False)   # deterministic hash of the combination
    filters_json = Column(Text, default="{}")            # JSON: [{type, value}, ...] + entity
    summary = Column(Text, default="")
    post_count = Column(Integer, default=0)
    model_used = Column(String(50), default="")
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    __table_args__ = (
        Index("ix_comention_summary_key", "analysis_run_id", "filters_key", unique=True),
    )


# --- Database initialization ---

import os

DATA_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(__file__))), "data")
DB_PATH = os.path.join(DATA_DIR, "db.sqlite")


def get_engine(db_path=None):
    if db_path is None:
        db_path = DB_PATH
    os.makedirs(os.path.dirname(db_path), exist_ok=True)
    from sqlalchemy.pool import NullPool
    engine = create_engine(
        f"sqlite:///{db_path}",
        echo=False,
        connect_args={"check_same_thread": False},
        poolclass=NullPool,        # No pooling — closes connection on session.close()
    )
    # Enable WAL mode for better concurrency (allows concurrent reads + one writer)
    from sqlalchemy import event, text
    @event.listens_for(engine, "connect")
    def _set_sqlite_pragma(dbapi_conn, connection_record):
        cursor = dbapi_conn.cursor()
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA busy_timeout=5000")  # Wait up to 5s on lock
        cursor.execute("PRAGMA synchronous=NORMAL")
        cursor.close()
    return engine


# Module-level singleton engine — avoids creating a new engine on every request
_default_engine = None


def _get_default_engine():
    global _default_engine
    if _default_engine is None:
        _default_engine = get_engine()
    return _default_engine


# Module-level singleton sessionmaker — avoids re-creating factory every call
_SessionFactory = None
_ScopedSession = None


def get_session(engine=None):
    """Return a thread-local session.  Call remove_session() when done (middleware does this)."""
    global _SessionFactory, _ScopedSession
    if engine is not None:
        # Caller-provided engine → one-off session (e.g. tests, migrations)
        return sessionmaker(bind=engine)()
    if _ScopedSession is None:
        _SessionFactory = sessionmaker(bind=_get_default_engine())
        from sqlalchemy.orm import scoped_session
        _ScopedSession = scoped_session(_SessionFactory)
    return _ScopedSession()


def remove_session():
    """Remove (close + discard) the thread-local session.  Call after each request."""
    if _ScopedSession is not None:
        _ScopedSession.remove()


@contextmanager
def safe_session(engine=None):
    """Context manager that guarantees session.close() even on exceptions."""
    session = get_session(engine)
    try:
        yield session
    finally:
        session.close()


def init_db(db_path=None):
    """Create all tables. Safe to call multiple times."""
    engine = get_engine(db_path)
    Base.metadata.create_all(engine)
    # Lightweight column migrations for SQLite
    _migrate_columns(engine)
    return engine


def _migrate_columns(engine):
    """Add missing columns to existing tables (SQLite ALTER TABLE)."""
    from sqlalchemy import text, inspect
    insp = inspect(engine)
    existing_tables = insp.get_table_names()

    # Ensure analysis_runs table exists (for upgrades from pre-run schema)
    if "analysis_runs" not in existing_tables:
        Base.metadata.tables["analysis_runs"].create(engine)

    migrations = [
        ("projects", "analysis_guidance", "TEXT DEFAULT ''"),
        ("projects", "pipeline_config", "TEXT DEFAULT '{}'"),
        # PostAnalysis enhanced fields
        ("post_analysis", "summary", "TEXT DEFAULT ''"),
        ("post_analysis", "intent", "VARCHAR(30) DEFAULT ''"),
        ("post_analysis", "audience_type", "VARCHAR(30) DEFAULT ''"),
        ("post_analysis", "toxicity_score", "REAL DEFAULT 0.0"),
        ("post_analysis", "actionability_score", "REAL DEFAULT 0.0"),
        ("post_analysis", "entities_json", "TEXT DEFAULT '[]'"),
        ("post_analysis", "key_claims_json", "TEXT DEFAULT '[]'"),
        ("post_analysis", "narrative_tags_json", "TEXT DEFAULT '[]'"),
        # PostTopic enhanced fields
        ("post_topics", "topic_sentiment", "VARCHAR(20) DEFAULT ''"),
        ("post_topics", "topic_sentiment_score", "REAL DEFAULT 0.0"),
        ("post_topics", "rationale", "TEXT DEFAULT ''"),
        # Keyword enhanced field
        ("keywords", "sentiment_context", "VARCHAR(20) DEFAULT ''"),
        # AnalysisRun FK columns
        ("post_analysis", "analysis_run_id", "INTEGER REFERENCES analysis_runs(id)"),
        ("post_topics", "analysis_run_id", "INTEGER REFERENCES analysis_runs(id)"),
        ("keywords", "analysis_run_id", "INTEGER REFERENCES analysis_runs(id)"),
        ("post_entities", "analysis_run_id", "INTEGER REFERENCES analysis_runs(id)"),
        # ThreadAnalysisResult
        ("thread_analysis_results", "source_url", "VARCHAR(2048) DEFAULT ''"),
        ("thread_analysis_results", "source_created_date", "VARCHAR(30) DEFAULT ''"),
        ("analysis_runs", "has_consolidated_tags", "INTEGER DEFAULT 0"),
        ("tag_definitions", "data_source", "VARCHAR(20) DEFAULT 'combined'"),
        ("analysis_runs", "has_consolidated_dims", "INTEGER DEFAULT 0"),
        ("thread_tags", "source_url", "VARCHAR(2048) DEFAULT ''"),
        ("thread_tags", "reviewed", "INTEGER DEFAULT 0"),
        ("tag_definitions", "keyword_config", "TEXT DEFAULT ''"),
        ("tag_definitions", "max_body_chars", "INTEGER DEFAULT 3000"),
        ("tag_definitions", "max_comments", "INTEGER DEFAULT 30"),
        ("tag_definitions", "max_comment_chars", "INTEGER DEFAULT 300"),
        ("tag_definitions", "max_total_chars", "INTEGER DEFAULT 9000"),
        ("scrape_jobs", "nickname", "VARCHAR(200) DEFAULT ''"),
        ("scrape_jobs", "default_entity", "VARCHAR(200) DEFAULT ''"),
        ("scrape_jobs", "default_geography", "VARCHAR(200) DEFAULT ''"),
        ("analysis_runs", "has_consolidated_entities", "INTEGER DEFAULT 0"),
        ("post_entities", "canonical_name", "VARCHAR(255) DEFAULT ''"),
        ("analysis_runs", "data_capabilities", "TEXT DEFAULT '{}'"),
    ]
    with engine.connect() as conn:
        for table, column, col_type in migrations:
            if table not in existing_tables:
                continue
            existing = {c["name"] for c in insp.get_columns(table)}
            if column not in existing:
                conn.execute(text(f'ALTER TABLE {table} ADD COLUMN {column} {col_type}'))
                conn.commit()

    # Fix thread_analysis_results: drop NOT NULL + FK on raw_post_id
    _fix_tar_raw_post_id(engine)

    # Drop legacy UNIQUE constraint on post_analysis (raw_post_id, project_id)
    # SQLite requires recreating the table to remove constraints
    _drop_post_analysis_unique(engine)

    # Backfill: assign existing results to a synthetic "Legacy" run per project
    _backfill_legacy_runs(engine)

    # Make thread_tags.raw_post_id nullable (needed for fetched-source tags)
    _fix_thread_tags_nullable(engine)


def _fix_tar_raw_post_id(engine):
    """Recreate thread_analysis_results to remove NOT NULL + FK on raw_post_id."""
    from sqlalchemy import text, inspect
    insp = inspect(engine)
    if "thread_analysis_results" not in insp.get_table_names():
        return
    cols = {c["name"]: c for c in insp.get_columns("thread_analysis_results")}
    # Only migrate if raw_post_id is still NOT NULL
    if "raw_post_id" not in cols or cols["raw_post_id"].get("nullable", True):
        return
    with engine.connect() as conn:
        conn.execute(text("ALTER TABLE thread_analysis_results RENAME TO _tar_old"))
        conn.execute(text("""
            CREATE TABLE thread_analysis_results (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                analysis_run_id INTEGER NOT NULL REFERENCES analysis_runs(id),
                raw_post_id INTEGER DEFAULT 0,
                source_url VARCHAR(2048) DEFAULT '',
                analysis_spec_id VARCHAR(100) NOT NULL,
                analysis_type VARCHAR(50) NOT NULL,
                llm_group_id INTEGER DEFAULT 0,
                model_used VARCHAR(50) DEFAULT '',
                result_json TEXT DEFAULT '{}',
                error TEXT DEFAULT '',
                created_at DATETIME
            )
        """))
        conn.execute(text("""
            INSERT INTO thread_analysis_results
                (id, analysis_run_id, raw_post_id, source_url, analysis_spec_id,
                 analysis_type, llm_group_id, model_used, result_json, error, created_at)
            SELECT id, analysis_run_id, COALESCE(raw_post_id, 0),
                   COALESCE(source_url, ''), analysis_spec_id,
                   analysis_type, llm_group_id, model_used, result_json, error, created_at
            FROM _tar_old
        """))
        conn.execute(text("DROP TABLE _tar_old"))
        conn.commit()


def _fix_thread_tags_nullable(engine):
    """Recreate thread_tags to make raw_post_id nullable and add source_url column."""
    from sqlalchemy import text, inspect
    insp = inspect(engine)
    if "thread_tags" not in insp.get_table_names():
        return
    cols = {c["name"]: c for c in insp.get_columns("thread_tags")}
    # Only migrate if raw_post_id is still NOT NULL
    if "raw_post_id" not in cols or cols["raw_post_id"].get("nullable", True):
        return
    print("[migrate] Recreating thread_tags to make raw_post_id nullable...")
    with engine.connect() as conn:
        # Drop indexes first
        indexes = conn.execute(text(
            "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='thread_tags' AND name NOT LIKE 'sqlite_%'"
        )).fetchall()
        for (idx_name,) in indexes:
            conn.execute(text(f"DROP INDEX IF EXISTS {idx_name}"))
        conn.execute(text("ALTER TABLE thread_tags RENAME TO _thread_tags_old"))
        conn.commit()
    # Create new table from SQLAlchemy model
    Base.metadata.tables["thread_tags"].create(engine)
    with engine.connect() as conn:
        # Check if old table had source_url column
        old_cols = {c["name"] for c in insp.get_columns("_thread_tags_old")}
        if "source_url" in old_cols:
            conn.execute(text("""
                INSERT INTO thread_tags (id, raw_post_id, tag_definition_id, source_url, matched, score, reason, tagged_at)
                SELECT id, raw_post_id, tag_definition_id, source_url, matched, score, reason, tagged_at
                FROM _thread_tags_old
            """))
        else:
            conn.execute(text("""
                INSERT INTO thread_tags (id, raw_post_id, tag_definition_id, matched, score, reason, tagged_at)
                SELECT id, raw_post_id, tag_definition_id, matched, score, reason, tagged_at
                FROM _thread_tags_old
            """))
        conn.execute(text("DROP TABLE _thread_tags_old"))
        conn.commit()
    print("[migrate] thread_tags table recreated with nullable raw_post_id.")


def _drop_post_analysis_unique(engine):
    """Recreate post_analysis without the old UNIQUE(raw_post_id, project_id) constraint."""
    from sqlalchemy import text
    with engine.connect() as conn:
        ddl = conn.execute(text(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='post_analysis'"
        )).scalar()
        if not ddl or "uq_post_project" not in ddl:
            return  # Already clean
        print("[migrate] Dropping legacy UNIQUE constraint from post_analysis...")
        # Drop existing indexes that would conflict with the new table
        indexes = conn.execute(text(
            "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='post_analysis' AND name NOT LIKE 'sqlite_%'"
        )).fetchall()
        for (idx_name,) in indexes:
            conn.execute(text(f"DROP INDEX IF EXISTS {idx_name}"))
        conn.execute(text("ALTER TABLE post_analysis RENAME TO _post_analysis_old"))
        conn.commit()
        # Create the new table via SQLAlchemy metadata (no UNIQUE constraint)
        Base.metadata.tables["post_analysis"].create(engine)
        # Copy all data
        with engine.connect() as conn2:
            conn2.execute(text("""
                INSERT INTO post_analysis
                SELECT * FROM _post_analysis_old
            """))
            conn2.execute(text("DROP TABLE _post_analysis_old"))
            conn2.commit()
        print("[migrate] post_analysis table recreated without UNIQUE constraint.")


def _backfill_legacy_runs(engine):
    """Create a 'Legacy' AnalysisRun for each project that has orphaned results (no run_id)."""
    from sqlalchemy import text
    Session = sessionmaker(bind=engine)
    session = Session()
    try:
        # Find projects that have post_analysis rows without an analysis_run_id
        orphan_projects = session.execute(
            text("SELECT DISTINCT project_id FROM post_analysis WHERE analysis_run_id IS NULL")
        ).fetchall()
        for (pid,) in orphan_projects:
            # Check if a legacy run already exists
            existing = session.query(AnalysisRun).filter_by(
                project_id=pid, name="Legacy (pre-run)"
            ).first()
            if existing:
                run_id = existing.id
            else:
                legacy = AnalysisRun(
                    project_id=pid, name="Legacy (pre-run)",
                    status="done", steps=json.dumps(["sentiment", "keywords", "topics", "summarize"]),
                    config_snapshot="{}", topic_snapshot="[]",
                )
                session.add(legacy)
                session.flush()
                run_id = legacy.id

            # Backfill all orphan rows for this project
            session.execute(text(
                "UPDATE post_analysis SET analysis_run_id = :rid WHERE project_id = :pid AND analysis_run_id IS NULL"
            ), {"rid": run_id, "pid": pid})
            session.execute(text(
                "UPDATE post_entities SET analysis_run_id = :rid WHERE project_id = :pid AND analysis_run_id IS NULL"
            ), {"rid": run_id, "pid": pid})
            # Keywords and post_topics don't have project_id directly — backfill via post_analysis join
            session.execute(text(
                "UPDATE keywords SET analysis_run_id = :rid WHERE analysis_run_id IS NULL AND raw_post_id IN "
                "(SELECT raw_post_id FROM post_analysis WHERE project_id = :pid)"
            ), {"rid": run_id, "pid": pid})
            session.execute(text(
                "UPDATE post_topics SET analysis_run_id = :rid WHERE analysis_run_id IS NULL AND raw_post_id IN "
                "(SELECT raw_post_id FROM post_analysis WHERE project_id = :pid)"
            ), {"rid": run_id, "pid": pid})

        session.commit()
    except Exception:
        session.rollback()
    finally:
        session.close()
