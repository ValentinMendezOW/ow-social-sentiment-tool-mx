"""
Strict contracts for the analysis pipeline framework.

Every pipeline — whether built-in or custom — must accept ThreadInput
and return ThreadOutput.  The tool only inspects these two types.
"""
from __future__ import annotations

from enum import Enum
from typing import Any, Optional
from pydantic import BaseModel, Field


# ── Thread-level input (immutable, built by the tool) ────────────────

class CommentInput(BaseModel):
    """One comment inside a thread."""
    comment_id: str = ""
    parent_id: str = ""
    author: str = ""
    body: str = ""
    score: int = 0
    depth: int = 0


class ThreadInput(BaseModel):
    """Everything the tool knows about a single thread.
    Pipelines receive one of these per thread."""
    thread_id: str                       # RawPost.id (DB PK)
    source_url: str = ""
    subreddit: str = ""
    title: str = ""
    body: str = ""                       # post selftext
    snippet: str = ""
    author: str = ""
    score: int = 0
    num_comments: int = 0
    created_date: Optional[str] = None   # ISO-8601
    comments: list[CommentInput] = Field(default_factory=list)


# ── Analysis type identifiers ────────────────────────────────────────

class AnalysisType(str, Enum):
    IDENTIFICATION = "identification"
    SENTIMENT = "sentiment"
    ENTITY_SENTIMENT = "entity_sentiment"
    PAIRWISE_COMPARISON = "pairwise_comparison"
    DIMENSION = "dimension"
    TOPIC_TAGGING = "topic_tagging"
    CUSTOM = "custom"


# ── Per-type output schemas ──────────────────────────────────────────

class EntityRef(BaseModel):
    name: str
    type: str = "company"               # target | competitor | other
    mentions: int = 1
    confidence: float = 1.0

class IdentificationItem(BaseModel):
    """One identification observation at thread/poster/comment level."""
    source_type: str = ""               # "thread" | "poster" | "comment"
    comment_id: str = ""
    author: str = ""
    entities: list[EntityRef] = Field(default_factory=list)
    topics: list[str] = Field(default_factory=list)  # topics discussed (optional)
    entity_topics: dict[str, list[str]] = Field(default_factory=dict)  # entity -> [topics] mapping

class IdentificationResult(BaseModel):
    """What entities and topics are discussed, and how they pair up."""
    items: list[IdentificationItem] = Field(default_factory=list)

class SentimentItem(BaseModel):
    source_type: str = ""               # "thread" | "poster" | "comment"
    comment_id: str = ""                # populated for source_type="comment"
    author: str = ""                    # comment/poster author
    label: str = "neutral"              # positive | negative | neutral | mixed
    score: float = 0.0                  # –1.0 … +1.0
    emotions: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)  # e.g. ["echoing", "complaint", "praise"]
    summary: str = ""

class SentimentResult(BaseModel):
    """Sentiment items across the thread. Each item is typed as thread/poster/comment."""
    items: list[SentimentItem] = Field(default_factory=list)

class EntitySentimentItem(BaseModel):
    """One entity-sentiment observation at thread/poster/comment level."""
    source_type: str = ""               # "thread" | "poster" | "comment"
    comment_id: str = ""
    author: str = ""
    entity: str = ""
    sentiment: str = "neutral"
    score: float = 0.0
    context: str = ""
    tags: list[str] = Field(default_factory=list)

class EntitySentimentResult(BaseModel):
    """Sentiment broken down by entity. Items carry source_type for level."""
    items: list[EntitySentimentItem] = Field(default_factory=list)

class PairwiseComparisonItem(BaseModel):
    source_type: str = ""               # "thread" | "poster" | "comment"
    comment_id: str = ""
    author: str = ""
    entity_a: str
    entity_b: str
    topics: list[str] = Field(default_factory=list)  # topic areas of the comparison
    winner: str = ""                    # entity name or "tie"
    evidence: str = ""
    score_delta: float = 0.0            # intensity of difference, 0.1-1.0 in 0.1 increments; positive = a better
    # Backward compat: old runs stored a single "dimension" string
    dimension: str = ""

    def model_post_init(self, __context):
        """Migrate old dimension field to topics list."""
        if self.dimension and not self.topics:
            self.topics = [self.dimension]

class PairwiseComparisonResult(BaseModel):
    """Direct comparisons between entity pairs."""
    comparisons: list[PairwiseComparisonItem] = Field(default_factory=list)

class DimensionItem(BaseModel):
    source_type: str = ""               # "thread" | "poster" | "comment"
    comment_id: str = ""                # populated for source_type="comment"
    author: str = ""                    # comment/poster author
    name: str                           # dimension name
    question: str = ""
    evidence: str = ""
    entity_scores: dict[str, Optional[float]] = Field(default_factory=dict)  # entity -> score (-1..+1)
    tags: list[str] = Field(default_factory=list)  # descriptive tags
    # Legacy fields (backward compat with old runs)
    entity: str = ""
    entity_score: Optional[float] = None
    score: float = 0.0
    max_score: float = 5.0

class DimensionResult(BaseModel):
    """Scoring on user-defined strategic dimensions."""
    dimensions: list[DimensionItem] = Field(default_factory=list)

class TopicTagItem(BaseModel):
    """One topic-tag observation at thread or poster level."""
    source_type: str = ""               # "thread" | "poster"
    author: str = ""
    entity: str = ""                    # optional: which entity this topic relates to
    tag: str = ""
    confidence: float = 1.0
    evidence: str = ""

class FlaggedComment(BaseModel):
    """A comment flagged as important to the discourse."""
    comment_id: str = ""
    author: str = ""
    reason: str = ""                    # why this comment is important
    topics: list[str] = Field(default_factory=list)  # related topics
    entity: str = ""                    # related entity, if any

class TopicTaggingResult(BaseModel):
    """Thread/poster topics + flagged important comments."""
    items: list[TopicTagItem] = Field(default_factory=list)
    flagged_comments: list[FlaggedComment] = Field(default_factory=list)


# ── Output contract (what the tool consumes) ─────────────────────────

# Map from analysis type string to its result model
RESULT_SCHEMA_MAP: dict[str, type[BaseModel]] = {
    AnalysisType.IDENTIFICATION: IdentificationResult,
    AnalysisType.SENTIMENT: SentimentResult,
    AnalysisType.ENTITY_SENTIMENT: EntitySentimentResult,
    AnalysisType.PAIRWISE_COMPARISON: PairwiseComparisonResult,
    AnalysisType.DIMENSION: DimensionResult,
    AnalysisType.TOPIC_TAGGING: TopicTaggingResult,
}

class PrefilterResult(BaseModel):
    """Result of running a single prefilter on a thread."""
    passed: bool = False
    reason: str = ""
    score: float = 0.0

class ThreadOutput(BaseModel):
    """Combined output for one thread.  Each key in ``results`` is an
    analysis-type string; the value is the typed result dict."""
    thread_id: str
    results: dict[str, Any] = Field(default_factory=dict)
    errors: dict[str, str] = Field(default_factory=dict)  # type -> error msg
    prefilter_results: dict[str, PrefilterResult] = Field(default_factory=dict)  # prefilter_id -> result


# ── Analysis spec (what the user configures per project) ─────────────

class DimensionSpec(BaseModel):
    """One strategic dimension defined by the user."""
    name: str
    question: str = ""
    guidance: str = ""

class PrefilterSpec(BaseModel):
    """A named pre-analysis filter that selects threads by existing tag results."""
    id: str                              # unique key, e.g. "mentions_target"
    name: str = ""                       # human-readable label
    tag_ids: list[int] = Field(default_factory=list)  # TagDefinition IDs to check
    match_mode: str = "any"              # "any" = thread passes if ANY tag matched, "all" = ALL tags must match
    threshold: float = 0.5              # minimum tag score to count as matched (0.0-1.0)
    # Legacy fields kept for backward compat during migration (ignored if tag_ids is set)
    prompt: str = ""
    model: str = "gpt-4.1-nano"

class AnalysisSpec(BaseModel):
    """One analysis the user wants to run."""
    id: str                              # unique key, e.g. "entity_id_1"
    type: str                            # AnalysisType value
    enabled: bool = True
    prefilter: str = ""                  # PrefilterSpec.id — only threads passing this filter are analyzed
    config: dict[str, Any] = Field(default_factory=dict)
    # type-specific config examples:
    #   identification: {"entities": ["Wells Fargo", "Chase"]}
    #   pairwise_comparison: {"pairs": [["WF","Chase"]], "dimensions": ["mobile_banking","fees"]}
    #   dimension: {"dimensions": [{"name":"Onboarding","question":"...","guidance":"..."}]}
    #   topic_tagging: {"topics": ["mobile banking","fees","customer service"]}

class LLMGroupSpec(BaseModel):
    """A group of analyses sent together in one LLM call per thread."""
    id: int = 1
    model: str = "gpt-5-mini"
    analyses: list[str] = Field(default_factory=list)   # AnalysisSpec.id values

class PromptLibrary(BaseModel):
    """A named free-text prompt section shared across all analyses."""
    id: str                              # unique key, e.g. "topics", "entities", "geography"
    label: str = ""                      # human-readable label shown in UI
    content: str = ""                    # free-text content injected into the system prompt


class PipelineConfig(BaseModel):
    """Full pipeline configuration stored per project."""
    analyses: list[AnalysisSpec] = Field(default_factory=list)
    llm_groups: list[LLMGroupSpec] = Field(default_factory=list)
    prefilters: list[PrefilterSpec] = Field(default_factory=list)
    prompt_libraries: list[PromptLibrary] = Field(default_factory=list)
    pipeline: str = "builtin"            # "builtin" or "custom:<module_name>"
    max_workers: int = 8                 # parallel LLM calls per group
