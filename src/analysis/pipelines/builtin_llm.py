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
    return f"<{tag}>\\n{content}\\n</{tag}>"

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
        f'Each item is an object with these fields:\n'
        f'  - **source_type**: one of "thread", "poster", "comment"\n'
        f'  - **comment_id**: the comment_id string (only for source_type "comment", empty otherwise)\n'
        f'  - **author**: the author name\n'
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
        f'Each item is an object with these fields:\n'
        f'  - **source_type**: one of "thread", "poster", "comment"\n'
        f'  - **comment_id**: the comment_id string (only for source_type "comment", empty otherwise)\n'
        f'  - **author**: the author name\n'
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
        f'Each item is an object with these fields:\n'
        f'  - **source_type**: one of "thread", "poster", "comment"\n'
        f'  - **comment_id**: the comment_id string (only for source_type "comment", empty otherwise)\n'
        f'  - **author**: the author name\n'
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
    dim_block = _tag_block("DIMENSIONS", "\n".join(dims) if dims else "(auto)")
    return (
        f'## {spec.id}: Pairwise Comparisons\n'
        f'Identify any direct comparisons between these pairs:\n{pair_block}\n'
        f'Dimensions to look for:\n{dim_block}\n'
        f'If <DIMENSIONS> is (auto), infer dimensions from the discussion.\n'
        f'Return a list under "comparisons" where each item has:\n'
        f'  - **source_type**: one of "thread", "poster", "comment"\n'
        f'  - **comment_id**: comment_id only when source_type is "comment" (empty otherwise)\n'
        f'  - **author**: author name\n'
        f'  - **entity_a**, **entity_b**, **dimension**\n'
        f'  - **winner**: entity name or "tie"\n'
        f'  - **evidence**\n'
        f'  - **score_delta**: positive means entity_a is better\n\n'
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
        f'Score the thread on each strategic dimension below (0 to 5 scale).\n'
        f'Entities of interest: {", ".join(entities)}.\n'
        f'Dimensions (editable):\n{dim_edit_block}\n'
        f'Expanded dimension details:\n{dim_prompt_block}\n'
        f'For each dimension return:\n'
        f'  - **name**, **question**, **score** (0-5), **evidence**\n'
        f'Dimension tag catalog (editable):\n{dim_tags_block}\n'
        f'{tag_instruction}'
        f'  - **entity_scores**: map of entity name to score (0-5). '
        f'ONLY include entities that are actually discussed or relevant to this dimension '
        f'in this thread. If an entity is not mentioned or not relevant, '
        f'set its value to null or omit it entirely. Do NOT assign default scores '
        f'to entities that are not discussed.\n'
        f'If the thread has no content relevant to ANY of these dimensions, set "{spec.id}" to null.\n'
        f'Output key: "{spec.id}" with sub-key: dimensions (list).'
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
        f'Each item is an object with these fields:\n'
        f'  - **source_type**: one of "thread", "poster"\n'
        f'  - **author**: the author name\n'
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

    return (
        "You are an expert analyst. For the Reddit thread provided, perform ALL "
        "of the following analyses and return a single JSON object.\n\n"
        "CRITICAL: The output MUST be a valid JSON object with these top-level keys: "
        f"{', '.join(spec_ids)}. Each key contains the results for that analysis.\n\n"
        "IMPORTANT: If a thread is NOT RELEVANT to a particular analysis (e.g. no entities "
        "are mentioned for identification, no comparisons exist for pairwise), set that "
        "key to null instead of fabricating results.\n\n"
        "COMMENT-LEVEL RESULTS: Where an analysis asks for comment-level output, "
        "ONLY include comments that are actually relevant to that analysis. "
        "Do NOT include entries for irrelevant or trivial comments. "
        "Reference comments by their comment_id as shown in the input.\n\n"
        + "\n\n".join(analysis_blocks)
        + guidance_block
        + "\n\nRespond with ONLY the JSON object. No markdown, no explanation."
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
        """Run prefilters on all threads. Returns {filter_id: {thread_idx: {passed, reason, score}}}."""
        from ...llm.gpt_tools import get_client, parallel_run_gpt, parse_json_string

        if not prefilters:
            return {}

        results: dict[str, dict[int, dict]] = {}

        for pf in prefilters:
            config = _get_llm_config(pf.model)
            client = get_client(config)

            system_prompt = (
                f"{pf.prompt}\n\n"
                "Respond with JSON: {\"pass\": true/false, \"score\": 0.0-1.0, \"reason\": \"brief explanation\"}\n"
                "Return pass=true if the thread matches this filter, false otherwise."
            )

            messages_list = []
            for thread in threads:
                thread_text = _build_thread_text(thread)
                messages_list.append([
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": thread_text},
                ])

            logger.info(f"Prefilter '{pf.id}' ({pf.model}): {len(threads)} threads")

            llm_results = parallel_run_gpt(
                client, config["deployment"], messages_list,
                response_type="json", max_workers=max_workers, max_tokens=150,
            )

            # Persist raw prefilter responses
            if output_dir:
                pf_file = output_dir / f"prefilter_{pf.id}.jsonl"
                try:
                    with open(pf_file, "w", encoding="utf-8") as f:
                        for idx, raw in enumerate(llm_results):
                            f.write(json.dumps({
                                "thread_id": threads[idx].thread_id,
                                "filter_id": pf.id,
                                "raw_response": raw,
                                "ts": datetime.now(timezone.utc).isoformat(),
                            }, ensure_ascii=False) + "\n")
                except Exception as e:
                    logger.error(f"Failed to persist prefilter results: {e}")

            pf_results: dict[int, dict] = {}
            for i, raw in enumerate(llm_results):
                try:
                    parsed = parse_json_string(raw, client, config["deployment"]) if isinstance(raw, str) else raw
                    if isinstance(parsed, dict):
                        passed = bool(parsed.get("pass", False))
                        score = float(parsed.get("score", 0.0))
                        reason = parsed.get("reason", "")
                        # Apply threshold
                        if score < pf.threshold:
                            passed = False
                        pf_results[i] = {"passed": passed, "reason": reason, "score": score}
                    else:
                        pf_results[i] = {"passed": False, "reason": "unexpected response type", "score": 0.0}
                except Exception as e:
                    pf_results[i] = {"passed": False, "reason": f"parse error: {e}", "score": 0.0}

            passed_count = sum(1 for r in pf_results.values() if r["passed"])
            logger.info(f"Prefilter '{pf.id}': {passed_count}/{len(threads)} threads passed")
            results[pf.id] = pf_results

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

        # ── Run prefilters ──
        prefilter_map: dict[str, dict[int, dict]] = {}  # filter_id -> {thread_idx -> result}
        if prefilters:
            # Only run prefilters that are actually referenced by enabled specs
            used_filter_ids = {s.prefilter for s in specs if s.prefilter}
            active_prefilters = [pf for pf in prefilters if pf.id in used_filter_ids]
            if active_prefilters:
                prefilter_map = self.run_prefilters(
                    threads, active_prefilters, max_workers=max_workers, output_dir=output_dir,
                )
                # Store prefilter results on ThreadOutput
                for pf_id, pf_results in prefilter_map.items():
                    for idx, res in pf_results.items():
                        results[idx].prefilter_results[pf_id] = PrefilterResult(**res)

        def _thread_passes_prefilter(thread_idx: int, spec: AnalysisSpec) -> bool:
            """Check if a thread passes the prefilter required by a spec."""
            if not spec.prefilter:
                return True  # no prefilter required
            pf_results = prefilter_map.get(spec.prefilter, {})
            res = pf_results.get(thread_idx)
            return res["passed"] if res else True  # pass if prefilter wasn't run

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

            # Determine which threads need to be sent for this group.
            # A thread is sent if at least one spec in the group needs it.
            thread_indices = []  # indices into the original threads list
            for i in range(len(threads)):
                if any(_thread_passes_prefilter(i, s) for s in group_specs):
                    thread_indices.append(i)

            if not thread_indices:
                logger.info(f"LLM group {group.id}: all threads filtered out by prefilters, skipping")
                completed[0] += len(threads)
                if on_progress:
                    on_progress(completed[0], total_calls)
                continue

            system_prompt = _build_system_prompt(group_specs, ctx)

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
                    _thread_passes_prefilter, results, client, config,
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
                    response_type="json", max_workers=max_workers, max_tokens=4096,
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
                        _thread_passes_prefilter, results, client, config,
                    )
                    completed[0] += 1
                    if on_progress:
                        on_progress(completed[0], total_calls)

        return results

    @staticmethod
    def _parse_and_store(
        raw, orig_idx, group_specs, spec_map,
        prefilter_check, results, client, config,
    ):
        """Parse a single raw LLM response and store into results."""
        from ...llm.gpt_tools import parse_json_string

        if not raw:
            for s in group_specs:
                results[orig_idx].errors[s.id] = "LLM returned empty response"
            return
        try:
            parsed = parse_json_string(raw, client, config["deployment"])
            if isinstance(parsed, dict):
                for key, value in parsed.items():
                    spec = spec_map.get(key)
                    if spec and not prefilter_check(orig_idx, spec):
                        continue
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

        messages = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": thread_text},
        ]

        raw = run_gpt(
            client, config["deployment"], messages,
            response_type="json", max_tokens=4096,
        )
        if not raw:
            raise RuntimeError("LLM returned empty response")

        parsed = parse_json_string(raw, client, config["deployment"])
        if not isinstance(parsed, dict):
            raise RuntimeError(f"Expected dict, got {type(parsed)}")
        return parsed


# ── Register on import ───────────────────────────────────────────────
register_pipeline("builtin", BuiltinLLMPipeline)
