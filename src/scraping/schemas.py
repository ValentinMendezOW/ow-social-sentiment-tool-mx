"""
Canonical data schemas for scraped content.
Any external tool writing data must match these Pydantic models.
"""
from datetime import datetime
from typing import Optional
from pydantic import BaseModel, Field


class ScrapedPost(BaseModel):
    """Canonical schema for a scraped post/article from any source."""
    source_type: str = Field(..., description="reddit, twitter, news, csv")
    source_url: str = Field(..., description="Original URL of the content")
    source_id: str = Field(default="", description="Platform-specific ID (e.g., Reddit post ID)")
    scrape_status: str = Field(default="partial", description="partial or full")

    title: str = Field(default="")
    body: str = Field(default="", description="Full text content / selftext")
    snippet: str = Field(default="", description="Short preview (first ~300 chars or title)")
    author: str = Field(default="")
    source_created_date: Optional[datetime] = None
    score: int = Field(default=0, description="Upvotes, likes, etc.")
    num_comments: int = Field(default=0)
    subreddit: str = Field(default="", description="Subreddit name (Reddit only)")
    market: str = Field(default="", description="Location/market tag")

    comments: list["ScrapedComment"] = Field(default_factory=list)
    metadata: dict = Field(default_factory=dict, description="Any extra source-specific fields")


class ScrapedComment(BaseModel):
    """A comment/reply within a scraped thread."""
    comment_id: str = Field(default="")
    parent_id: str = Field(default="", description="Parent comment ID or post ID")
    author: str = Field(default="")
    body: str = Field(default="")
    score: int = Field(default=0)
    created_date: Optional[datetime] = None
    depth: int = Field(default=0, description="Nesting depth (0 = top-level reply)")


class DiscoveredLink(BaseModel):
    """A link discovered during Phase A (link discovery)."""
    url: str
    title: str = ""
    snippet: str = ""
    body: str = Field(default="", description="Full selftext / body (populated after preview)")
    top_comments: list[str] = Field(default_factory=list, description="Top comment bodies (populated after preview)")
    score: int = 0
    num_comments: int = 0
    subreddit: str = ""
    source_id: str = ""
    source_created_date: Optional[datetime] = None
    preview_fetched: bool = Field(default=False, description="Whether preview phase has run")
    metadata: dict = Field(default_factory=dict)


class RelevanceResult(BaseModel):
    """Result of Phase B (LLM relevance filtering)."""
    url: str
    title: str = ""
    snippet: str = ""
    relevant: bool = False
    relevance_score: float = Field(default=0.0, ge=0.0, le=1.0)
    reason: str = ""
    user_override: Optional[bool] = Field(default=None, description="Manual approve/reject by user")
