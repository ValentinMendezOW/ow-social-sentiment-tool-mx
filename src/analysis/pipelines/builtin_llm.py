"""
Built-in LLM analysis pipeline.

Groups the enabled analyses by LLM-call group, builds a combined prompt
for each group, sends to the specified model, and parses the structured
JSON response back into the contract output types.
"""
from __future__ import annotations

import json
import logging
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .contracts import (
    AnalysisSpec, AnalysisType, LLMGroupSpec,
    ThreadInput, ThreadOutput, RESULT_SCHEMA_MAP,
)
from .orchestrator import PipelineBase, register_pipeline

logger = logging.getLogger(__name__)

# ── Model name → gpt_config variable mapping ─────────────────────────

_MODEL_MAP = {
    "gpt-4.1":       "azure_api",
    "gpt-4.1-mini":  "azure_api_mini",
    "gpt-4.1-nano":  "azure_api_nano",
    "gpt-5-mini":    "azure_api_5_mini",
    "gpt-5.4-mini":  "azure_api_5_4_mini",
    "gpt-5.1":       "azure_api_5",
}


def _get_llm_config(model: str):
    """Return the azure config dict for a model name."""
    from ...llm import gpt_config
    attr = _MODEL_MAP.get(model)
    if attr:
        return getattr(gpt_config, attr)
    raise ValueError(f"Unknown model: {model!r}. Available: {list(_MODEL_MAP.keys())}")


# ── Prompt builders per analysis type ────────────────────────────────

def _tag_block(tag: str, content: str) -> str:
    content = (content or "").strip()
    return f"<{tag}>\n{content}\n</{tag}>"

def _prompt_identification(spec: AnalysisSpec, ctx: dict) -> str:
    entities = spec.config.get("entities") or _all_entities(ctx)
    topics = spec.config.get("topics", [])
    topic_instruction = ""
    if topics:
        topic_instruction = (
            f'Also identify which topics from this list are discussed: {", ".join(topics)}.\n'
            f'If no predefined topics fit, you may create appropriate tags.\n'
        )
    else:
        topic_instruction = (
            'Also identify the key topics discussed (create appropriate tags).\n'
        )
    return (
        f'## {spec.id}: Entity & Topic Identification\n'
        f'Identify which of these entities are discussed: '
        f'{", ".join(entities)}.\n'
        f'{topic_instruction}'
        f'Return an array of items under key "{spec.id}".\n'
        f'Each item has these **additional** fields (beyond the shared source fields):\n'
        f'  - **entities**: list of {{name, type (target/competitor/other), mentions, confidence}}\n'
        f'  - **topics**: list of topic strings discussed at this level\n'
        f'  - **entity_topics**: map of entity name to list of topics they are associated with '
        f'(e.g. {{"Wells Fargo": ["mobile banking", "fees"]}}). Only populate when an entity '
        f'is clearly discussed in the context of specific topics.\n\n'
        f'Produce exactly these items:\n'
        f'  1. **One "thread" item** — aggregated entities and topics across the entire thread.\n'
        f'  2. **One "poster" item** — entities and topics from the original poster.\n'
        f'  3. **Zero or more "comment" items** — ONLY for comments that mention entities '
        f'or discuss notable topics. Skip irrelevant/trivial comments.\n\n'
        f'The output format is: {{"{spec.id}": {{"items": [...]}}}}\n'
        f'If NONE of these entities or topics are found, set "{spec.id}" to null.'
    )


def _prompt_sentiment(spec: AnalysisSpec, ctx: dict) -> str:
    # Optional user-defined tags the LLM should pick from
    tags = spec.config.get("sentiment_tags") or []
    tags_block = _tag_block("SENTIMENT_TAGS", ", ".join(tags) if tags else "(auto)")
    tag_instruction = ""
    if tags:
        tag_instruction = (
            f'  - **tags**: pick zero or more from <SENTIMENT_TAGS>. '
            f'You may also add one custom tag if none of the provided options fit.\n'
        )
    else:
        tag_instruction = (
            '  - **tags**: <SENTIMENT_TAGS> is set to (auto), so assign descriptive tags such as "complaint", "praise", '
            '"frustration", "recommendation", "question", "echoing", "sarcasm", "warning", etc. '
            'Use "echoing" when a commenter is simply agreeing with / amplifying someone '
            "else's strong sentiment without adding new substance.\n"
        )

    return (
        f'## {spec.id}: Sentiment Analysis\n'
        f'Return an array of sentiment items under key "{spec.id}".\n'
        f'Each item has these **additional** fields (beyond the shared source fields):\n'
        f'  - **label**: positive / negative / neutral / mixed\n'
        f'  - **score**: -1.0 to 1.0\n'
        f'  - **emotions**: list of emotion words\n'
        f'Tag catalog (editable):\n{tags_block}\n'
        f'{tag_instruction}'
        f'  - **summary**: brief explanation\n\n'
        f'Produce exactly these items:\n'
        f'  1. **One "thread" item** — overall sentiment of the entire discussion.\n'
        f'  2. **One "poster" item** — sentiment of the original poster (main post + '
        f'any OP comments, identified by matching the POST AUTHOR). Combine into one item.\n'
        f'  3. **Zero or more "comment" items** — ONLY for comments with strong/notable '
        f'sentiment. Skip neutral, trivial, or short agreement comments UNLESS they echo '
        f'a strong sentiment (in which case include them with tag "echoing").\n\n'
        f'The output format is: {{"{spec.id}": {{"items": [...]}}}}\n'
        f'If the thread has no meaningful content, set "{spec.id}" to null.'
    )


def _prompt_entity_sentiment(spec: AnalysisSpec, ctx: dict) -> str:
    entities = spec.config.get("entities") or _all_entities(ctx)
    tags = spec.config.get("entity_sentiment_tags") or []
    tag_instruction = ""
    if tags:
        tag_instruction = (
            f'  - **tags**: pick zero or more from: {tags}. '
            f'You may add one custom tag if none fit.\n'
        )
    else:
        tag_instruction = (
            '  - **tags**: assign descriptive tags such as "complaint", "praise", '
            '"frustration", "recommendation", "comparison", "loyalty", "switching", etc.\n'
        )
    return (
        f'## {spec.id}: Entity-Level Sentiment\n'
        f'For each entity mentioned ({", ".join(entities)}), determine the sentiment '
        f'expressed toward that entity.\n'
        f'Return an array of items under key "{spec.id}".\n'
        f'Each item has these **additional** fields (beyond the shared source fields):\n'
        f'  - **entity**: the entity name\n'
        f'  - **sentiment**: positive / negative / neutral / mixed\n'
        f'  - **score**: -1.0 to 1.0\n'
        f'  - **context**: brief supporting evidence\n'
        f'{tag_instruction}\n'
        f'Produce exactly these items:\n'
        f'  1. **"thread" items** — one per entity with overall sentiment across the thread.\n'
        f'  2. **"poster" items** — one per entity the OP discusses.\n'
        f'  3. **"comment" items** — ONLY for comments that express sentiment toward '
        f'entities. Skip irrelevant comments. Include comment_id and author.\n\n'
        f'Only include entities that are actually discussed at each level.\n'
        f'The output format is: {{"{spec.id}": {{"items": [...]}}}}\n'
        f'If NONE of these entities are discussed, set "{spec.id}" to null.'
    )


def _prompt_pairwise(spec: AnalysisSpec, ctx: dict) -> str:
    pairs = spec.config.get("pairs", [])
    dims = spec.config.get("dimensions", [])
    if not pairs:
        entities = _all_entities(ctx)
        pairs = [[entities[i], entities[j]]
                 for i in range(len(entities)) for j in range(i + 1, len(entities))]
    pair_str = "; ".join(f"{a} vs {b}" for a, b in pairs)
    pair_block = _tag_block("PAIRS", pair_str if pair_str else "(auto)")
    dim_block = _tag_block("TOPICS", "\n".join(dims) if dims else "(auto)")
    return (
        f'## {spec.id}: Pairwise Comparisons\n'
        f'Identify any direct comparisons between these pairs:\n{pair_block}\n'
        f'Topics to look for:\n{dim_block}\n'
        f'If <TOPICS> is (auto), infer topics from the discussion.\n'
        f'Return a list under "comparisons" where each item has the shared source fields plus:\n'
        f'  - **entity_a**, **entity_b**\n'
        f'  - **topics**: list of topic areas this comparison covers (multi-select)\n'
        f'  - **winner**: entity name or "tie"\n'
        f'  - **evidence**: brief textual evidence from the post/comment\n'
        f'  - **score_delta**: how strong the preference is, from 0.1 (slight) to 1.0 (decisive),\n'
        f'    in increments of 0.1. Positive means entity_a is preferred.\n'
        f'    This measures the INTENSITY of the comparison, not a raw sentiment score.\n\n'
        f'Produce comparisons at THREE levels:\n'
        f'  1. **thread** — overall comparisons made across the discussion.\n'
        f'  2. **poster** — comparisons stated by the original poster.\n'
        f'  3. **comment** — only comments that actually contain a comparison.\n\n'
        f'Only include comparisons that are actually made or clearly implied.\n'
        f'If the thread contains NO comparisons between any of these entities, set "{spec.id}" to null.\n'
        f'Output key: "{spec.id}" with sub-key: comparisons (list).'
    )


def _prompt_dimension(spec: AnalysisSpec, ctx: dict) -> str:
    dims = spec.config.get("dimensions", [])
    entities = _all_entities(ctx)
    # Optional user-defined tags
    dim_tags = spec.config.get("dimension_tags") or []
    dim_tags_block = _tag_block("DIMENSION_TAGS", ", ".join(dim_tags) if dim_tags else "(auto)")
    tag_instruction = ""
    if dim_tags:
        tag_instruction = (
            f'  - **tags**: pick zero or more from <DIMENSION_TAGS>. '
            f'You may add one custom tag if none fit.\n'
        )
    else:
        tag_instruction = (
            '  - **tags**: <DIMENSION_TAGS> is set to (auto), so assign descriptive tags such as "strength", "weakness", '
            '"opportunity", "risk", "differentiator", "pain_point", "neutral", etc.\n'
        )
    prompt_lines = []
    edit_lines = []
    for d in dims:
        name = d.get("name", "") if isinstance(d, dict) else str(d)
        question = d.get("question", "") if isinstance(d, dict) else ""
        guidance = d.get("guidance", "") if isinstance(d, dict) else ""
        line = f'  - **{name}**: {question}'
        if guidance:
            line += f' ({guidance})'
        prompt_lines.append(line)
        edit_line = f'{name}: {question}'.strip()
        if edit_line and edit_line != ":":
            edit_lines.append(edit_line)
    dim_prompt_block = "\n".join(prompt_lines) if prompt_lines else "  (none specified)"
    dim_edit_block = _tag_block("DIMENSIONS", "\n".join(edit_lines) if edit_lines else "(none specified)")
    return (
        f'## {spec.id}: Dimension Analysis\n'
        f'Score the thread on each strategic dimension below.\n'
        f'Entities of interest: {", ".join(entities)}.\n\n'
        f'Dimensions (editable):\n{dim_edit_block}\n'
        f'Expanded dimension details:\n{dim_prompt_block}\n\n'
        f'For each dimension that is relevant, return one entry per source item '
        f'(the thread itself, the poster, and/or individual comments).\n'
        f'The same post may touch multiple dimensions, and different entities '
        f'may appear in different dimensions.\n\n'
        f'Each entry has the shared source fields plus:\n'
        f'  - **name**: dimension name\n'
        f'  - **question**: the dimension question\n'
        f'  - **evidence**: brief supporting text (1-2 sentences)\n'
        f'  - **entity_scores**: map of entity name → score. '
        f'Score scale: -1 (strong negative), -0.5 (negative), 0 (neutral), 0.5 (positive), 1 (strong positive). '
        f'Only include entities actually discussed/relevant in that item. Examples:\n'
        f'    {{"entity_scores": {{"Wells Fargo": -1, "Chase": 0.5}}}}\n'
        f'    {{"entity_scores": {{"Huntington": 0.5}}}}\n'
        f'    {{"entity_scores": {{}}}}\n'
        f'Dimension tag catalog (editable):\n{dim_tags_block}\n'
        f'{tag_instruction}'
        f'\nCRITICAL RULES:\n'
        f'- Each entry is ONE source item (thread/poster/comment) on ONE dimension.\n'
        f'- Include separate entries for distinct items discussing the same dimension.\n'
        f'- Only include entries where the content is genuinely relevant to that dimension.\n'
        f'- If a specific comment has no relevant signal for any dimension, omit it entirely.\n'
        f'- If the thread has no content relevant to ANY configured dimension, '
        f'set "{spec.id}" to null.\n'
        f'\nOutput key: "{spec.id}" with sub-key: dimensions (list).'
    )


def _prompt_topic_tagging(spec: AnalysisSpec, ctx: dict) -> str:
    topics = spec.config.get("topics", [])
    entities = spec.config.get("entities") or _all_entities(ctx)
    topics_block = _tag_block("TOPICS", ", ".join(topics) if topics else "(auto)")
    if topics:
        instruction = 'Assign relevant topics from <TOPICS>.'
    else:
        instruction = 'Identify the key topics discussed (create appropriate tags), since <TOPICS> is (auto).'
    return (
        f'## {spec.id}: Topic Tagging\n'
        f'Topic catalog (editable):\n{topics_block}\n'
        f'{instruction}\n'
        f'Entities of interest: {", ".join(entities)}.\n'
        f'Return TWO arrays under key "{spec.id}":\n\n'
        f'### 1. "items" — topic tags at thread and poster level\n'
        f'Each item has the shared source fields (source_type is "thread" or "poster" only here) plus:\n'
        f'  - **entity**: the entity associated with this topic (leave empty if general)\n'
        f'  - **tag**: the topic tag\n'
        f'  - **confidence**: 0.0 to 1.0\n'
        f'  - **evidence**: brief supporting text\n\n'
        f'Produce exactly these items:\n'
        f'  - **"thread" items** — topics for the overall thread.\n'
        f'  - **"poster" items** — topics from the original poster.\n\n'
        f'Populate the entity field when a topic is clearly associated with a specific entity '
        f'(e.g. entity="Wells Fargo", tag="mobile banking"). Leave entity empty for general topics.\n\n'
        f'### 2. "flagged_comments" — important individual comments\n'
        f'Do NOT tag topics per comment. Instead, flag specific comments that are '
        f'particularly important to the discourse — insightful analysis, key complaints, '
        f'unique experiences, influential opinions, or significant counterpoints.\n'
        f'Each flagged comment is an object with:\n'
        f'  - **comment_id**: the comment_id string\n'
        f'  - **author**: the commenter name\n'
        f'  - **reason**: brief explanation of why this comment is important\n'
        f'  - **topics**: list of topic tags this comment relates to\n'
        f'  - **entity**: the related entity (leave empty if general)\n\n'
        f'Only flag truly important comments — typically 0 to 5 per thread.\n\n'
        f'The output format is: {{"{spec.id}": {{"items": [...], "flagged_comments": [...]}}}}\n'
        f'If no topics apply, set "{spec.id}" to null.'
    )


def _prompt_custom(spec: AnalysisSpec, ctx: dict) -> str:
    prompt = spec.config.get("prompt", "Analyze this content.")
    output_desc = spec.config.get("output_description", "Return your analysis results.")
    return (
        f'## {spec.id}: Custom Analysis\n'
        f'{prompt}\n'
        f'{output_desc}\n'
        f'Output key: "{spec.id}".'
    )


_PROMPT_BUILDERS = {
    AnalysisType.IDENTIFICATION: _prompt_identification,
    AnalysisType.SENTIMENT: _prompt_sentiment,
    AnalysisType.ENTITY_SENTIMENT: _prompt_entity_sentiment,
    AnalysisType.PAIRWISE_COMPARISON: _prompt_pairwise,
    AnalysisType.DIMENSION: _prompt_dimension,
    AnalysisType.TOPIC_TAGGING: _prompt_topic_tagging,
    AnalysisType.CUSTOM: _prompt_custom,
}


def get_default_prompt(spec: AnalysisSpec, ctx: dict) -> str:
    """Return the default prompt block for a single analysis spec.

    Public API — used by the UI endpoint to show users the default before editing.
    """
    builder = _PROMPT_BUILDERS.get(spec.type, _prompt_custom)
    return builder(spec, ctx)


def _all_entities(ctx: dict) -> list[str]:
    """Extract all entity names from project context."""
    out = []
    if ctx.get("target_company"):
        out.append(ctx["target_company"])
    for c in ctx.get("competitors", []):
        if c and c not in out:
            out.append(c)
    return out or ["(no entities configured)"]


# ── Thread → LLM message builder ────────────────────────────────────

def _build_thread_text(thread: ThreadInput) -> str:
    """Render a thread into a text block for the LLM."""
    parts = [
        f"TITLE: {thread.title}",
        f"SUBREDDIT: r/{thread.subreddit}" if thread.subreddit else "",
        f"SCORE: {thread.score}  |  COMMENTS: {thread.num_comments}",
        f"AUTHOR: {thread.author}" if thread.author else "",
        "",
        "POST BODY:",
        thread.body or thread.snippet or "(no body)",
    ]
    if thread.comments:
        parts.append("")
        parts.append(f"--- COMMENTS ({len(thread.comments)}) ---")
        for c in thread.comments[:50]:  # limit to 50 comments per call
            parts.append(f"  [comment_id:{c.comment_id}] [score:{c.score}] {c.author or 'anon'}: {c.body}")
    return "\n".join(p for p in parts if p is not None)


def _build_system_prompt(
    specs: list[AnalysisSpec],
    ctx: dict,
) -> str:
    """Build the system prompt that combines all analyses in this group."""
    analysis_blocks = []
    for spec in specs:
        # Use prompt_override if the user customized the prompt, else build default
        override = spec.config.get("prompt_override", "").strip()
        if override:
            analysis_blocks.append(override)
        else:
            builder = _PROMPT_BUILDERS.get(spec.type, _prompt_custom)
            analysis_blocks.append(builder(spec, ctx))

    spec_ids = [s.id for s in specs]

    # Inject project-level analysis guidance if present
    guidance_block = ""
    guidance = ctx.get("analysis_guidance", "").strip()
    if guidance:
        guidance_block = f"\n\nADDITIONAL GUIDANCE FROM THE USER:\n{guidance}\n"

    # Build a concrete example of the expected output shape
    example_keys = []
    for s in specs:
        if s.type == AnalysisType.PAIRWISE_COMPARISON:
            example_keys.append(f'  "{s.id}": {{"comparisons": [...]}}')
        elif s.type == AnalysisType.DIMENSION:
            example_keys.append(f'  "{s.id}": {{"dimensions": [...]}}')
        elif s.type == AnalysisType.TOPIC_TAGGING:
            example_keys.append(f'  "{s.id}": {{"items": [...], "flagged_comments": [...]}}')
        else:
            example_keys.append(f'  "{s.id}": {{"items": [...]}}')
    output_example = "{\n" + ",\n".join(example_keys) + "\n}"

    # Build prompt library sections (shared context for topics, entities, etc.)
    library_block = ""
    prompt_libraries = ctx.get("prompt_libraries", [])
    active_libs = [lib for lib in prompt_libraries if lib.get("content", "").strip()]
    if active_libs:
        lib_parts = ["# SHARED REFERENCE LIBRARIES",
                      "The following reference libraries are shared across ALL analyses below. "
                      "Use them as default context unless an individual analysis provides its own "
                      "overriding definitions for the same concept (analysis-specific definitions take precedence).\n"]
        for lib in active_libs:
            label = lib.get("label") or lib.get("id", "library")
            lib_parts.append(f"## {label}\n{lib['content'].strip()}\n")
        library_block = "\n".join(lib_parts) + "\n\n"

    return (
        "You are a rigorous expert analyst specializing in social media discourse analysis. "
        "You will receive a Reddit thread (original post + comments) and must perform "
        f"{len(specs)} distinct analyses, returning ALL results in a single JSON object.\n\n"

        "# OUTPUT FORMAT\n"
        f"Return a valid JSON object with exactly these top-level keys: {', '.join(spec_ids)}.\n"
        f"Expected structure:\n```\n{output_example}\n```\n"
        "Each key maps to the results for that analysis. "
        "Set a key to **null** if the thread is genuinely not relevant to that analysis "
        "(e.g. no entities mentioned, no comparisons made). "
        "Do NOT fabricate results to fill in keys — null is the correct answer when content is irrelevant.\n\n"

        + library_block +

        "# SHARED CONVENTIONS FOR ALL ANALYSES\n"
        "Most analyses return arrays of items. Each item MUST include these shared fields:\n"
        "  - **source_type**: one of \"thread\", \"poster\", \"comment\"\n"
        "  - **comment_id**: the comment_id string from the input (ONLY for source_type \"comment\"; empty string otherwise)\n"
        "  - **author**: the author name (empty string for \"thread\" items)\n\n"
        "Source-type rules:\n"
        "  - **\"thread\"** = an aggregate view across the entire discussion\n"
        "  - **\"poster\"** = the original post author (OP). Combine the OP's main post AND any "
        "OP follow-up comments into a single \"poster\" item (identify OP by matching the POST AUTHOR)\n"
        "  - **\"comment\"** = a single comment. Always include the comment_id from the input. "
        "Only include comments that are **actually relevant** to that analysis — skip trivial, "
        "irrelevant, or short agreement comments unless they carry notable signal.\n\n"

        "# QUALITY STANDARDS\n"
        "- Be thorough: extract all genuinely present signals. Do not skip relevant content.\n"
        "- Be precise: use exact entity names as given, exact comment_ids from input.\n"
        "- Be evidence-based: ground every score and label in the actual text.\n"
        "- Balanced depth: give each analysis appropriate attention even in a combined call. "
        "Do not rush later analyses.\n"
        "- **Subreddit context**: The SUBREDDIT field tells you which community the thread "
        "was posted in. Use this as strong contextual signal — e.g. a post in r/WellsFargo "
        "discussing credit card fees is about Wells Fargo even if the bank name is never "
        "mentioned. Similarly, brand-specific subreddits imply the entity for entity "
        "identification, sentiment, and dimension scoring. However, do not force a connection "
        "if the post is clearly off-topic or spam.\n"
        "- **Score/upvotes**: The SCORE field on the post and [score:N] on each comment "
        "indicate community engagement (upvotes minus downvotes). Higher scores suggest "
        "the community resonates with the content. Use this as context when assessing "
        "overall thread-level sentiment and when deciding which comments have notable signal.\n\n"

        f"# ANALYSES ({len(specs)} total)\n\n"
        + "\n\n".join(analysis_blocks)
        + guidance_block
        + "\n\nRespond with ONLY the JSON object. No markdown fences, no explanation, no preamble."
    )


# ── Chunk size for incremental LLM batches ───────────────────────────
CHUNK_SIZE = 1000


def _load_cached_responses(output_dir: Path | None) -> dict[tuple[str, int], str]:
    """Load previously-persisted raw LLM responses keyed by (thread_id, group_id)."""
    cache: dict[tuple[str, int], str] = {}
    if not output_dir:
        return cache
    raw_file = output_dir / "raw_llm_responses.jsonl"
    if not raw_file.exists():
        return cache
    try:
        with open(raw_file, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                rec = json.loads(line)
                tid = rec.get("thread_id", "")
                gid = rec.get("group_id", 0)
                raw = rec.get("raw_response")
                if tid and raw is not None:
                    cache[(tid, gid)] = raw
        logger.info(f"Loaded {len(cache)} cached raw LLM responses from {raw_file}")
    except Exception as e:
        logger.warning(f"Could not load cached responses: {e}")
    return cache


# ── Pipeline implementation ──────────────────────────────────────────

class BuiltinLLMPipeline(PipelineBase):
    """Default pipeline: groups analyses into LLM calls, sends each thread."""

    def analyze_thread(
        self,
        thread: ThreadInput,
        specs: list[AnalysisSpec],
        groups: list[LLMGroupSpec],
        project_context: dict[str, Any] | None = None,
    ) -> ThreadOutput:
        ctx = project_context or {}
        spec_map = {s.id: s for s in specs}
        output = ThreadOutput(thread_id=thread.thread_id)
        thread_text = _build_thread_text(thread)

        for group in groups:
            group_specs = [spec_map[sid] for sid in group.analyses if sid in spec_map]
            if not group_specs:
                continue
            try:
                result = self._call_llm(thread_text, group_specs, group.model, ctx)
                output.results.update(result)
            except Exception as e:
                logger.error(f"LLM group {group.id} failed for thread {thread.thread_id}: {e}")
                for s in group_specs:
                    output.errors[s.id] = str(e)

        # Handle any specs not assigned to a group (put them in a default call)
        grouped_ids = {sid for g in groups for sid in g.analyses}
        ungrouped = [s for s in specs if s.id not in grouped_ids]
        if ungrouped:
            default_model = groups[0].model if groups else "gpt-5-mini"
            try:
                result = self._call_llm(thread_text, ungrouped, default_model, ctx)
                output.results.update(result)
            except Exception as e:
                for s in ungrouped:
                    output.errors[s.id] = str(e)

        return output

    def run_prefilters(
        self,
        threads: list[ThreadInput],
        prefilters: list,  # list[PrefilterSpec]
        max_workers: int = 8,
        output_dir: Path | None = None,
    ) -> dict[str, dict[int, dict]]:
        """Run prefilters on all threads using existing tag results.
        Returns {filter_id: {thread_idx: {passed, reason, score}}}."""
        from ...db.models import get_session, ThreadTag

        if not prefilters:
            return {}

        results: dict[str, dict[int, dict]] = {}
        session = get_session()

        try:
            for pf in prefilters:
                if not pf.tag_ids:
                    # No tags configured — all threads pass
                    logger.info(f"Prefilter '{pf.id}': no tags configured, all threads pass")
                    results[pf.id] = {i: {"passed": True, "reason": "no tags configured", "score": 1.0}
                                       for i in range(len(threads))}
                    continue

                # Build lookup: for each tag_id, get set of thread identifiers that pass the threshold
                # Threads can be identified by raw_post_id (DB mode) or source_url (preview mode)
                tag_matched: dict[int, set] = {}  # tag_id -> set of thread_id strings
                for tid in pf.tag_ids:
                    rows = session.query(ThreadTag).filter(
                        ThreadTag.tag_definition_id == tid,
                        ThreadTag.score >= pf.threshold,
                    ).all()
                    matched_ids = set()
                    for row in rows:
                        if row.raw_post_id:
                            matched_ids.add(str(row.raw_post_id))
                        if row.source_url:
                            matched_ids.add(row.source_url)
                    tag_matched[tid] = matched_ids

                pf_results: dict[int, dict] = {}
                for i, thread in enumerate(threads):
                    # Check if thread matches based on match_mode
                    checks = []
                    for tid in pf.tag_ids:
                        hit = (thread.thread_id in tag_matched[tid] or
                               thread.source_url in tag_matched[tid])
                        checks.append(hit)

                    if pf.match_mode == "all":
                        passed = all(checks)
                    else:  # "any"
                        passed = any(checks)

                    pf_results[i] = {
                        "passed": passed,
                        "reason": f"tags({'all' if pf.match_mode == 'all' else 'any'}): {sum(checks)}/{len(checks)} matched",
                        "score": 1.0 if passed else 0.0,
                    }

                passed_count = sum(1 for r in pf_results.values() if r["passed"])
                logger.info(f"Prefilter '{pf.id}' (tags {pf.tag_ids}, mode={pf.match_mode}): "
                            f"{passed_count}/{len(threads)} threads passed")
                results[pf.id] = pf_results
        finally:
            session.close()

        return results

    def analyze_batch(
        self,
        threads: list[ThreadInput],
        specs: list[AnalysisSpec],
        groups: list[LLMGroupSpec],
        project_context: dict[str, Any] | None = None,
        on_progress: Any = None,
        max_workers: int = 8,
        output_dir: Path | None = None,
        prefilters: list | None = None,
    ) -> list[ThreadOutput]:
        """Batch analysis using parallel LLM calls per group."""
        from ...llm.gpt_tools import get_client, parallel_run_gpt, parse_json_string
        from .contracts import PrefilterResult

        ctx = project_context or {}
        spec_map = {s.id: s for s in specs}
        results = [ThreadOutput(thread_id=t.thread_id) for t in threads]

        # ── Load cached responses for resume ──
        response_cache = _load_cached_responses(output_dir)

        # ── Run prefilters (global — filter threads before any analysis) ──
        prefilter_map: dict[str, dict[int, dict]] = {}  # filter_id -> {thread_idx -> result}
        if prefilters:
            prefilter_map = self.run_prefilters(
                threads, prefilters, max_workers=max_workers, output_dir=output_dir,
            )
            # Store prefilter results on ThreadOutput
            for pf_id, pf_results in prefilter_map.items():
                for idx, res in pf_results.items():
                    results[idx].prefilter_results[pf_id] = PrefilterResult(**res)

        def _thread_passes_prefilters(thread_idx: int) -> bool:
            """Check if a thread passes ALL configured prefilters."""
            if not prefilter_map:
                return True
            for pf_id, pf_results in prefilter_map.items():
                res = pf_results.get(thread_idx)
                if res and not res["passed"]:
                    return False
            return True

        # Process each LLM group separately (different models possible)
        grouped_ids = {sid for g in groups for sid in g.analyses}
        ungrouped = [s for s in specs if s.id not in grouped_ids]

        all_groups = list(groups)
        if ungrouped:
            # Create implicit group for ungrouped specs
            default_model = groups[0].model if groups else "gpt-5-mini"
            all_groups.append(LLMGroupSpec(
                id=max((g.id for g in groups), default=0) + 1,
                model=default_model,
                analyses=[s.id for s in ungrouped],
            ))

        total_calls = len(threads) * len(all_groups)
        completed = [0]

        for group in all_groups:
            group_specs = [spec_map[sid] for sid in group.analyses if sid in spec_map]
            if not group_specs:
                continue

            config = _get_llm_config(group.model)
            client = get_client(config)

            # Determine which threads to send (global prefilter)
            thread_indices = []  # indices into the original threads list
            for i in range(len(threads)):
                if _thread_passes_prefilters(i):
                    thread_indices.append(i)

            if not thread_indices:
                logger.info(f"LLM group {group.id}: all threads filtered out by prefilters, skipping")
                completed[0] += len(threads)
                if on_progress:
                    on_progress(completed[0], total_calls)
                continue

            system_prompt = _build_system_prompt(group_specs, ctx)
            # Scale max_tokens: 4096 base + 2048 per additional analysis
            group_max_tokens = 4096 + max(0, len(group_specs) - 1) * 2048

            # ── Split thread_indices into cached (resume) vs. new ──
            cached_indices = []
            new_indices = []
            for i in thread_indices:
                if (threads[i].thread_id, group.id) in response_cache:
                    cached_indices.append(i)
                else:
                    new_indices.append(i)

            skipped_pf = len(threads) - len(thread_indices)
            logger.info(
                f"LLM group {group.id} ({group.model}): "
                f"{len(group_specs)} analyses × {len(thread_indices)} threads"
                + (f" ({skipped_pf} skipped by prefilter)" if skipped_pf else "")
                + (f" ({len(cached_indices)} resumed from cache)" if cached_indices else "")
            )

            # ── Parse cached responses first (instant, no LLM call) ──
            for orig_idx in cached_indices:
                raw = response_cache[(threads[orig_idx].thread_id, group.id)]
                self._parse_and_store(
                    raw, orig_idx, group_specs, spec_map,
                    results, client, config,
                )
                completed[0] += 1
                if on_progress:
                    on_progress(completed[0], total_calls)

            # ── Process new threads in chunks ──
            for chunk_start in range(0, len(new_indices), CHUNK_SIZE):
                chunk = new_indices[chunk_start : chunk_start + CHUNK_SIZE]

                messages_list = []
                for i in chunk:
                    thread_text = _build_thread_text(threads[i])
                    messages_list.append([
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": thread_text},
                    ])

                chunk_label = f"{chunk_start + 1}-{chunk_start + len(chunk)}/{len(new_indices)}"
                logger.info(f"  Sending chunk {chunk_label} for group {group.id}")

                llm_results = parallel_run_gpt(
                    client, config["deployment"], messages_list,
                    response_type="json", max_workers=max_workers, max_tokens=group_max_tokens,
                )

                # ── Persist raw responses immediately after this chunk ──
                if output_dir:
                    raw_file = output_dir / "raw_llm_responses.jsonl"
                    try:
                        with open(raw_file, "a", encoding="utf-8") as rf:
                            for idx, raw_resp in enumerate(llm_results):
                                orig_idx = chunk[idx]
                                rf.write(json.dumps({
                                    "thread_id": threads[orig_idx].thread_id,
                                    "group_id": group.id,
                                    "model": group.model,
                                    "spec_ids": group.analyses,
                                    "raw_response": raw_resp,
                                    "ts": datetime.now(timezone.utc).isoformat(),
                                }, ensure_ascii=False) + "\n")
                        logger.info(f"  Persisted {len(llm_results)} raw responses (chunk {chunk_label})")
                    except Exception as e:
                        logger.error(f"  Failed to persist raw LLM responses: {e}")

                # ── Parse results from this chunk ──
                for idx, raw in enumerate(llm_results):
                    orig_idx = chunk[idx]
                    self._parse_and_store(
                        raw, orig_idx, group_specs, spec_map,
                        results, client, config,
                    )
                    completed[0] += 1
                    if on_progress:
                        on_progress(completed[0], total_calls)

        return results

    @staticmethod
    def _parse_and_store(
        raw, orig_idx, group_specs, spec_map,
        results, client, config,
    ):
        """Parse a single raw LLM response and store into results."""
        from ...llm.gpt_tools import parse_json_string

        if not raw:
            for s in group_specs:
                results[orig_idx].errors[s.id] = "LLM returned empty response (likely content-filtered)"
            return

        # Detect error payloads returned by run_gpt on API failures
        try:
            _quick = json.loads(raw) if isinstance(raw, str) else None
            if isinstance(_quick, dict) and "error" in _quick:
                # Truncated output — try to salvage partial content
                if _quick.get("finish_reason") == "length":
                    partial = _quick.get("partial_content", "")
                    salvaged = {}
                    if partial:
                        try:
                            salvaged = parse_json_string(partial, client, config["deployment"])
                            if not isinstance(salvaged, dict):
                                salvaged = {}
                        except Exception:
                            salvaged = {}
                    spec_ids = {s.id for s in group_specs}
                    for key, value in salvaged.items():
                        if key in spec_ids:
                            results[orig_idx].results[key] = value
                    missing = spec_ids - set(salvaged.keys())
                    for sid in missing:
                        results[orig_idx].errors[sid] = "Output truncated (max tokens exceeded)"
                    if missing:
                        logger.warning(
                            f"Thread {results[orig_idx].thread_id}: output truncated, "
                            f"salvaged {len(salvaged)} analyses, missing: {missing}"
                        )
                    return
                # Other API errors (content filter, etc.)
                if len(_quick) == 1:
                    err_msg = str(_quick["error"])[:300]
                    label = "Content-filtered" if "content management policy" in err_msg.lower() or "content filter" in err_msg.lower() else "LLM error"
                    for s in group_specs:
                        results[orig_idx].errors[s.id] = f"{label}: {err_msg}"
                    return
        except (json.JSONDecodeError, TypeError):
            pass

        try:
            parsed = parse_json_string(raw, client, config["deployment"])
            if isinstance(parsed, dict):
                for key, value in parsed.items():
                    results[orig_idx].results[key] = value
            else:
                for s in group_specs:
                    results[orig_idx].errors[s.id] = f"Unexpected response type: {type(parsed)}"
        except Exception as e:
            for s in group_specs:
                results[orig_idx].errors[s.id] = f"Parse error: {e}"

    def _call_llm(
        self,
        thread_text: str,
        specs: list[AnalysisSpec],
        model: str,
        ctx: dict,
    ) -> dict[str, Any]:
        """Single LLM call for one thread and one group of analyses."""
        from ...llm.gpt_tools import get_client, run_gpt, parse_json_string

        config = _get_llm_config(model)
        client = get_client(config)
        system_prompt = _build_system_prompt(specs, ctx)
        call_max_tokens = 4096 + max(0, len(specs) - 1) * 2048

        messages = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": thread_text},
        ]

        raw = run_gpt(
            client, config["deployment"], messages,
            response_type="json", max_tokens=call_max_tokens,
        )
        if not raw:
            raise RuntimeError("LLM returned empty response (likely content-filtered)")

        # Detect error payloads from run_gpt
        try:
            _quick = json.loads(raw) if isinstance(raw, str) else None
            if isinstance(_quick, dict) and "error" in _quick and len(_quick) == 1:
                raise RuntimeError(f"LLM API error: {str(_quick['error'])[:300]}")
        except (json.JSONDecodeError, TypeError):
            pass

        parsed = parse_json_string(raw, client, config["deployment"])
        if not isinstance(parsed, dict):
            raise RuntimeError(f"Expected dict, got {type(parsed)}")
        return parsed


# ── Register on import ───────────────────────────────────────────────
register_pipeline("builtin", BuiltinLLMPipeline)
