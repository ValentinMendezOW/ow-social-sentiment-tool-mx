"""
Pipeline orchestrator — base class, registry, and runner.

Custom pipelines must subclass ``PipelineBase`` and register via
``register_pipeline(name, cls)``.  The runner loads the right pipeline
from the project's ``PipelineConfig.pipeline`` field.
"""
from __future__ import annotations

import importlib
import logging
from abc import ABC, abstractmethod
from pathlib import Path
from typing import Any

from .contracts import (
    ThreadInput, ThreadOutput, PipelineConfig, AnalysisSpec, LLMGroupSpec,
)

logger = logging.getLogger(__name__)

# ── Pipeline base class ──────────────────────────────────────────────

class PipelineBase(ABC):
    """Every pipeline (builtin or custom) must implement this interface."""

    @abstractmethod
    def analyze_thread(
        self,
        thread: ThreadInput,
        specs: list[AnalysisSpec],
        groups: list[LLMGroupSpec],
        project_context: dict[str, Any] | None = None,
    ) -> ThreadOutput:
        """Run all requested analyses on a single thread.

        Parameters
        ----------
        thread : ThreadInput
            Immutable thread data prepared by the tool.
        specs : list[AnalysisSpec]
            The enabled analysis definitions for this run.
        groups : list[LLMGroupSpec]
            LLM call grouping — which analyses share a single LLM call.
        project_context : dict
            Project-level info (target_company, competitors, aliases, guidance).

        Returns
        -------
        ThreadOutput
            Combined results keyed by analysis-spec id.
        """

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
        """Convenience: run analyze_thread on a list.

        Subclasses may override for batched LLM calls.
        """
        results = []
        for i, thread in enumerate(threads):
            try:
                out = self.analyze_thread(thread, specs, groups, project_context)
            except Exception as e:
                logger.error(f"Pipeline error on thread {thread.thread_id}: {e}")
                out = ThreadOutput(thread_id=thread.thread_id, errors={"_pipeline": str(e)})
            results.append(out)
            if on_progress:
                on_progress(i + 1, len(threads))
        return results


# ── Registry ─────────────────────────────────────────────────────────

_registry: dict[str, type[PipelineBase]] = {}


def register_pipeline(name: str, cls: type[PipelineBase]):
    """Register a pipeline class under the given name."""
    _registry[name] = cls
    logger.info(f"Registered pipeline: {name}")


def get_pipeline(name: str) -> PipelineBase:
    """Instantiate a registered pipeline by name.

    Supports ``"builtin"`` (the default), or ``"custom:<module.path>"``
    which will dynamically import a module and look for a class named
    ``Pipeline`` that subclasses ``PipelineBase``.
    """
    if name in _registry:
        return _registry[name]()

    if name.startswith("custom:"):
        module_path = name[len("custom:"):]
        try:
            mod = importlib.import_module(module_path)
            cls = getattr(mod, "Pipeline")
            if not issubclass(cls, PipelineBase):
                raise TypeError(f"{cls} is not a PipelineBase subclass")
            register_pipeline(name, cls)
            return cls()
        except Exception as e:
            raise ValueError(f"Failed to load custom pipeline '{module_path}': {e}") from e

    raise KeyError(f"Unknown pipeline: {name!r}. Registered: {list(_registry.keys())}")


# ── Runner ───────────────────────────────────────────────────────────

def run_pipeline(
    config: PipelineConfig,
    threads: list[ThreadInput],
    project_context: dict[str, Any] | None = None,
    on_progress: Any = None,
    output_dir: Path | None = None,
) -> list[ThreadOutput]:
    """High-level entry point — resolve pipeline, filter enabled specs, run."""
    pipeline = get_pipeline(config.pipeline)
    enabled = [s for s in config.analyses if s.enabled]
    if not enabled:
        logger.warning("No enabled analyses — nothing to do")
        return [ThreadOutput(thread_id=t.thread_id) for t in threads]

    logger.info(
        f"Running pipeline '{config.pipeline}' with {len(enabled)} analyses "
        f"on {len(threads)} threads in {len(config.llm_groups)} LLM group(s)"
        + (f" with {len(config.prefilters)} prefilter(s)" if config.prefilters else "")
    )
    return pipeline.analyze_batch(
        threads, enabled, config.llm_groups,
        project_context=project_context,
        on_progress=on_progress,
        max_workers=config.max_workers,
        output_dir=output_dir,
        prefilters=config.prefilters or None,
    )
