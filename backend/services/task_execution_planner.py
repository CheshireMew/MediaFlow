import hashlib
from pathlib import Path

from backend.config import settings
from backend.core.context import PipelineContext
from backend.models.application_errors import ApplicationError, ConflictError
from backend.models.pipeline_contracts import PipelineRequest
from backend.services.llm_clients import LlmClientProvider
from backend.services.task_assets import file_identity, verify_identity
from backend.services.translator.translation_session import (
    capture_translation_settings,
    provider_from_snapshot,
)
from backend.utils.atomic_files import copy_atomic


class TaskExecutionPlanner:
    def __init__(self, settings_manager, glossary_service):
        self._settings = settings_manager
        self._glossary = glossary_service

    @staticmethod
    def check_output_conflicts(request: PipelineRequest, tasks) -> None:
        def outputs(payload):
            return {str(Path(ref["path"]).resolve()).casefold()
                    for step in payload.get("steps", [])
                    if isinstance((ref := step.get("params", {}).get("output_ref")), dict)}
        requested = outputs(request.model_dump(mode="json"))
        if not requested:
            return
        for task in tasks:
            if task.status in {"pending", "running", "paused"} and requested & outputs(task.request_params or {}):
                raise ConflictError("Another active task owns the selected output path", code="task_output_conflict",
                                    details={"task_id": task.id})

    def prepare(self, task_id: str, request: PipelineRequest) -> dict:
        prepared = request.model_dump(mode="json")
        identities = []
        original_refs = {}
        root = settings.USER_DATA_DIR / "task-inputs" / hashlib.sha256(task_id.encode()).hexdigest()[:24]
        for step in prepared["steps"]:
            for key, ref in step["params"].items():
                if key == "output_ref" or not key.endswith("_ref") or not isinstance(ref, dict):
                    continue
                source = Path(ref["path"]).resolve()
                # The original runner resolves fallback inputs at their actual
                # step. A missing future/unused fallback must not block queuing.
                if not source.is_file():
                    continue
                identity = file_identity(source)
                if key in {"srt_ref", "watermark_ref"} or (
                    key == "context_ref" and source.suffix.lower() in {".srt", ".vtt", ".ass", ".ssa", ".txt"}
                ):
                    target = root / hashlib.sha256(str(source).encode()).hexdigest()[:16] / source.name
                    copy_atomic(source, target)
                    verify_identity(identity)
                    original_refs[str(target)] = dict(ref)
                    ref["path"] = str(target)
                    identities.append(file_identity(target, content=True))
                else:
                    identities.append(identity)
        translation = None
        if any(step["step_name"] == "translate" for step in prepared["steps"]):
            try:
                translation = capture_translation_settings(self._settings, self._glossary)
            except ApplicationError:
                if prepared["steps"][0]["step_name"] == "translate":
                    raise
                # A later translation dependency can be repaired while the
                # earlier download/transcription runs, as in the original flow.
            if translation is not None and not translation["provider"]:
                # Auto flows may download/transcribe while the provider is
                # configured. Translation takes its normal live settings then.
                translation = None
        return {"format": "mediaflow-execution-v1", "request": prepared, "inputs": identities,
                "original_refs": original_refs, "translation": translation}

    def prepare_resume(self, task_id: str, request: PipelineRequest, checkpoint: dict | None) -> tuple[dict, dict | None]:
        """Adopt an older task without replaying its completed steps or inputs."""
        ctx, next_step = PipelineContext.from_checkpoint(checkpoint)
        if next_step > len(request.steps) or ctx.history != [step.step_name for step in request.steps[:next_step]]:
            raise ValueError("Pipeline checkpoint does not match the persisted request")
        payload = request.model_dump(mode="json")
        remaining = payload["steps"][next_step:]
        if remaining:
            spec = self.prepare(task_id, PipelineRequest.model_validate({**payload, "steps": remaining}))
        else:
            spec = {"format": "mediaflow-execution-v1", "request": {**payload, "steps": []},
                    "inputs": [], "original_refs": {}, "translation": None}
        spec["request"]["steps"] = payload["steps"][:next_step] + spec["request"]["steps"]
        verify_execution_start(spec, checkpoint)
        if checkpoint is None:
            return spec, None

        adopted = ctx.to_checkpoint(next_step)
        references = {item.ref.path: item.kind == "subtitle" for item in ctx.artifacts if item.role == "output"}
        # Some older contexts also retain original inputs. Record those still
        # present, without requiring obsolete inputs of completed steps.
        for key in ("audio_ref", "video_ref", "subtitle_ref"):
            ref = getattr(ctx, key)
            if ref is not None and Path(ref.path).is_file():
                references.setdefault(ref.path, key == "subtitle_ref")
        adopted["artifact_identities"] = [file_identity(path, content=content)
            for path, content in references.items() if Path(path).is_file()]
        return spec, adopted

    def can_reuse(self, spec: dict | None) -> bool:
        if not spec or spec.get("format") != "mediaflow-execution-v1":
            return False
        originals = spec.get("original_refs", {})
        try:
            for identity in spec["inputs"]:
                original = originals.get(identity["path"])
                verify_identity({**identity, "path": original["path"]} if original else identity)
            if spec.get("translation"):
                current = capture_translation_settings(self._settings, self._glossary)
                previous_provider = provider_from_snapshot(spec["translation"])
                current_provider = provider_from_snapshot(current)
                if previous_provider is None or current_provider is None:
                    return False
                if LlmClientProvider.provider_fingerprint(previous_provider) != LlmClientProvider.provider_fingerprint(current_provider):
                    return False
                if spec["translation"]["terms"] != current["terms"]:
                    return False
        except (ConflictError, KeyError, ValueError, OSError):
            return False
        return True


def _step_input_paths(spec: dict, checkpoint: dict | None, step_index: int) -> set[str] | None:
    steps = spec.get("request", {}).get("steps")
    if not isinstance(steps, list):
        return None
    if step_index >= len(steps):
        return set()
    step = steps[step_index]
    params = step["params"]
    media = checkpoint or {}
    refs = []
    if step["step_name"] == "transcribe":
        refs = [media.get("audio_ref") or media.get("video_ref") or params.get("audio_ref")]
    elif step["step_name"] == "synthesize":
        refs = [media.get("video_ref") or params.get("video_ref"), params.get("watermark_ref")]
        if not (params.get("options") or {}).get("skip_subtitles"):
            refs.append(media.get("subtitle_ref") or params.get("srt_ref"))
    elif step["step_name"] == "clip_export":
        refs = [params.get("video_ref")]
        if params.get("render_mode", "burned") != "source":
            refs.append(params.get("watermark_ref"))
            if not (params.get("options") or {}).get("skip_subtitles"):
                refs.append(params.get("srt_ref"))
    # Translation consumes stored segments, not the file used to name output.
    return {str(Path(ref["path"]).resolve()) for ref in refs if isinstance(ref, dict) and ref.get("path")}


def verify_execution_start(spec: dict, checkpoint: dict | None = None) -> None:
    _, next_step = PipelineContext.from_checkpoint(checkpoint)
    verify_execution_spec(spec, checkpoint, step_index=next_step)


def verify_execution_spec(spec: dict, checkpoint: dict | None = None, *, step_index: int | None = None) -> None:
    if spec.get("format") != "mediaflow-execution-v1":
        raise ValueError("Unsupported task execution specification")
    paths = _step_input_paths(spec, checkpoint, step_index) if step_index is not None else None
    for identity in spec["inputs"]:
        if paths is None or str(Path(identity["path"]).resolve()) in paths:
            verify_identity(identity)
    if checkpoint:
        for identity in checkpoint.get("artifact_identities", []):
            if paths is None or str(Path(identity["path"]).resolve()) in paths:
                verify_identity(identity)
