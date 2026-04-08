"""
Analysis output schemas — Pydantic models for sentiment, aspects, topics, entities.
"""
from typing import Optional
from pydantic import BaseModel, Field


class Emotion(BaseModel):
    name: str = Field(..., description="e.g., frustration, satisfaction, anger, happiness")
    intensity: float = Field(default=0.5, ge=0.0, le=1.0)


class AspectSentiment(BaseModel):
    category: str = Field(..., description="Aspect category (configurable per project)")
    stance: str = Field(default="neutral", description="positive, negative, neutral")
    severity: int = Field(default=3, ge=1, le=5, description="1=minor, 5=critical")
    confidence: float = Field(default=0.5, ge=0.0, le=1.0)
    rationale: str = Field(default="")


class EntityMention(BaseModel):
    """An entity (company, person, product) mentioned in a post."""
    name: str = Field(..., description="Entity name")
    type: str = Field(default="company", description="company, person, product, brand, org, other")
    sentiment: str = Field(default="neutral", description="positive, negative, neutral, mixed")
    sentiment_score: float = Field(default=0.0, ge=-1.0, le=1.0)
    role: str = Field(default="mentioned", description="target, competitor, comparison, mentioned")


class KeyClaim(BaseModel):
    """A factual claim or statement extracted from a post."""
    claim: str = Field(..., description="The claim text")
    type: str = Field(default="experience", description="experience, comparison, opinion, fact, recommendation")
    verifiable: bool = Field(default=False)


class PostSentimentResult(BaseModel):
    """Full rich analysis result for a single post."""
    sentiment_label: str = Field(default="neutral", description="positive, negative, neutral, mixed")
    sentiment_score: float = Field(default=0.0, ge=-1.0, le=1.0)
    language: str = Field(default="en")
    summary: str = Field(default="", description="One-line LLM summary of the post")
    intent: str = Field(default="other", description="complaint, question, praise, review, comparison, recommendation, discussion, announcement, other")
    audience_type: str = Field(default="consumer", description="consumer, professional, investor, employee, media, other")
    toxicity_score: float = Field(default=0.0, ge=0.0, le=1.0)
    actionability_score: float = Field(default=0.0, ge=0.0, le=1.0)
    emotions: list[Emotion] = Field(default_factory=list)
    aspects: list[AspectSentiment] = Field(default_factory=list)
    entities: list[EntityMention] = Field(default_factory=list)
    key_claims: list[KeyClaim] = Field(default_factory=list)
    narrative_tags: list[str] = Field(default_factory=list)
    impact_score: float = Field(default=0.0, description="Computed: engagement * (1 + 2 * neg_intensity)")


class TopicMatch(BaseModel):
    """Result of topic tagging for a post."""
    topic_name: str
    topic_id: Optional[int] = None
    confidence: float = Field(default=1.0, ge=0.0, le=1.0)
    matched_by: str = Field(default="rule", description="rule or llm")


class KeywordResult(BaseModel):
    """Extracted keyword/phrase from TF-IDF."""
    word: str = ""
    phrase: str = ""
    tfidf_score: float = 0.0
    is_phrase: bool = False


class ThreadSummary(BaseModel):
    """Hierarchical summarization output for a thread."""
    main_takeaways: list[str] = Field(default_factory=list)
    debated_points: list[dict] = Field(default_factory=list)
    specifics: list[str] = Field(default_factory=list)
    quotes: list[str] = Field(default_factory=list)


class CategorySummary(BaseModel):
    """Aggregated summary for a topic category."""
    category_name: str
    thread_count: int = 0
    weight: float = 0.0
    main_takeaways: list[str] = Field(default_factory=list)
    debated_points: list[dict] = Field(default_factory=list)
    specifics: list[str] = Field(default_factory=list)
    quotes: list[str] = Field(default_factory=list)


class OverallSummary(BaseModel):
    """Top-level weighted synthesis across all categories."""
    overall_main_themes: list[str] = Field(default_factory=list)
    ranked_topics: list[dict] = Field(default_factory=list)
    cross_cutting_debates: list[dict] = Field(default_factory=list)
    practices_frameworks: list[str] = Field(default_factory=list)
    representative_quotes: list[str] = Field(default_factory=list)
    method_note: str = ""
