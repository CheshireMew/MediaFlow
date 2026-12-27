import hashlib
from pathlib import Path

from backend.services.task_paths import task_inputs_dir
from backend.core.context import PipelineContext
from backend.models.application_errors import ApplicationError, ConflictError
from backend.models.pipeline_contracts import PipelineRequest
from backend.services.llm_clients import LlmClientProvider
from backend.services.task_assets import checkpoint_identities, file_identity, verify_identity
from backend.services.translator.translation_session import (
    capture_translation_settings,
    provider_from_snapshot,
)
from backend.utils.atomic_files import copy_atomic, write_text_atomic
from backend.services.task_file_index import remember_private, share_outputs
from backend.services.workspace_outputs import check_export_target, verify_overwrite


class TaskExecutionPlanner:
    def __init__(self, settings_manager, glossary_service):
        self._settings = settings_manager
        self._glossary = glossary_service

    @staticmethod
    def check_output_conflicts(request: PipelineRequest, tasks, retry_of: str | None = None) -> None:
        from backend.services.task_publication import published_files
        def outputs(payload):
            return {str(Path(ref["path"]).resolve()).casefold()
                    for step in payload.get("steps", [])
                    if step.get("params", {}).get("overwrite_version") and isinstance((ref := step.get("params", {}).get("output_ref")), dict)}
        payload = request.model_dump(mode="json")
        requested = outputs(payload)
        if not requested:
            return
        inputs = [ref["path"] for step in payload["steps"] for key, ref in step["params"].items()
                  if key.endswith("_ref") and key != "output_ref" and isinstance(ref, dict)]
        for target in requested:
            check_export_target(target, inputs)
        for step in payload["steps"]:
            params = step["params"]
            if version := params.get("overwrite_version"):
                target = params["output_ref"]["path"]
                if Path(target).resolve() not in published_files(retry_of, "alias"):
                    verify_overwrite(target, version)
        for task in tasks:
            if task.status in {"pending", "running", "paused"} and requested & outputs(task.request_params or {}):
                raise ConflictError("Another active task owns the selected output path", code="task_output_conflict",
                                    details={"task_id": task.id})

    def prepare(self, task_id: str, request: PipelineRequest, *, upstream: dict | None = None) -> dict:
        prepared = request.model_dump(mode="json")
        identities = []
        original_refs = {}
        root = task_inputs_dir(task_id)
        missing = []
        for index, step in enumerate(prepared["steps"]):
            params = step["params"]
            snapshot = params.pop("subtitle_snapshot", None)
            if snapshot is not None:
                if not snapshot.strip():
                    raise ConflictError("Subtitle snapshot is empty", code="task_input_changed")
                target = root / step["step_name"] / "editor.srt"
                write_text_atomic(target, snapshot)
                remember_private(task_id, target)
                if params.get("srt_ref"):
                    original_refs[str(target)] = params["srt_ref"]
                params["srt_ref"] = {"path": str(target), "name": "editor.srt", "origin": "editor-snapshot"}
                identities.append({**file_identity(target, content=True), "inline": True})
            for key, ref in params.items():
                if key == "srt_ref" and snapshot is not None:
                    continue
                if key == "output_ref" or not key.endswith("_ref") or not isinstance(ref, dict):
                    continue
                source = Path(ref["path"]).resolve()
                # The original runner resolves fallback inputs at their actual
                # step. A missing future/unused fallback must not block queuing.
                if key == "watermark_ref" and (not source.is_file() or not source.stat().st_size):
                    raise ConflictError("Selected watermark is unavailable", code="watermark_missing")
                if not source.is_file() or not source.stat().st_size:
                    # A fallback can remain absent, but cannot become a new, untracked input.
                    if key != "context_ref":
                        missing.append(str(source))
                        if index == 0 and str(source) in _step_input_paths({"request": prepared}, upstream, 0):
                            raise ConflictError("Required task input is missing or empty", code="task_input_changed",
                                                details={"path": str(source)})
                    continue
                identity = file_identity(source)
                if key in {"video_ref", "audio_ref"}:
                    version = f"{identity['size']}:{identity['mtime_ns']}"
                    if ref.get("file_version") and ref["file_version"] != version:
                        raise ConflictError("Selected media changed. Reopen the file.", code="task_input_changed",
                                            details={"path": str(source)})
                    ref.update(size=identity["size"], file_version=version)
                if key in {"srt_ref", "watermark_ref"} or (
                    key == "context_ref" and source.suffix.lower() in {".srt", ".vtt", ".ass", ".ssa", ".txt"}
                ):
                    target = root / hashlib.sha256(str(source).encode()).hexdigest()[:16] / source.name
                    copy_atomic(source, target)
                    remember_private(task_id, target)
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
                "original_refs": original_refs, "translation": translation, "missing_inputs": missing}

    def prepare_resume(self, task_id: str, request: PipelineRequest, checkpoint: dict | None) -> tuple[dict, dict | None]:
        """Adopt an older task without replaying its completed steps or inputs."""
        ctx, next_step = PipelineContext.from_checkpoint(checkpoint)
        if next_step > len(request.steps) or ctx.history != [step.step_name for step in request.steps[:next_step]]:
            raise ValueError("Pipeline checkpoint does not match the persisted request")
        payload = request.model_dump(mode="json")
        remaining = payload["steps"][next_step:]
        if remaining:
            spec = self.prepare(task_id, PipelineRequest.model_validate({**payload, "steps": remaining}), upstream=checkpoint)
        else:
            spec = {"format": "mediaflow-execution-v1", "request": {**payload, "steps": []},
                    "inputs": [], "original_refs": {}, "translation": None}
        spec["request"]["steps"] = payload["steps"][:next_step] + spec["request"]["steps"]
        if checkpoint is None:
            verify_execution_start(spec, checkpoint)
            return spec, None

        adopted = ctx.to_checkpoint(next_step)
        references = {item.ref.path: item.kind == "subtitle" for item in ctx.artifacts if item.role == "output"}
        # Some older contexts also retain original inputs. Record those still
        # present, without requiring obsolete inputs of completed steps.
        for key in ("audio_ref", "video_ref", "subtitle_ref"):
            ref = getattr(ctx, key)
            if ref is not None and Path(ref.path).is_file():
                references.setdefault(ref.path, key == "subtitle_ref")
        adopted["artifact_identities"] = checkpoint_identities(checkpoint, references)
        verify_execution_start(spec, adopted)
        return spec, adopted

    def prepare_retry(self, task_id: str, request: PipelineRequest, previous, checkpoint):
        """Fork a failed attempt. Private input lifetimes must not depend on history retention."""
        from backend.services.task_assets import verify_task_outputs
        ctx, first = PipelineContext.from_checkpoint(checkpoint)
        expected = [s.step_name for s in request.steps[:first]]
        if first > len(request.steps) or ctx.history != expected:
            raise ConflictError("Retry checkpoint does not match the request", code="task_input_changed")
        spec = previous.execution_spec
        if not spec:
            spec, checkpoint = self.prepare_resume(task_id, request, checkpoint)
        else:
            verify_execution_start(spec, checkpoint)
            root = task_inputs_dir(task_id)
            originals = spec.get("original_refs", {})
            by_path = {item["path"]: item for item in spec["inputs"]}
            relocated = {}
            for step in spec["request"]["steps"][first:]:
                for key, ref in step["params"].items():
                    if not key.endswith("_ref") or not isinstance(ref, dict):
                        continue
                    old = ref["path"]
                    identity = by_path.get(old)
                    if not identity or not (old in originals or identity.get("inline")):
                        continue
                    if old not in relocated:
                        verify_identity(identity)
                        path = Path(old)
                        target = root / path.parent.name / path.name
                        copy_atomic(path, target)
                        remember_private(task_id, target)
                        verify_identity({**identity, "path": str(target)})
                        identity["path"] = relocated[old] = str(target)
                        if old in originals:
                            originals[str(target)] = originals[old]
                    ref["path"] = relocated[old]
            verify_execution_start(spec, checkpoint)
        from backend.services.task_publication import inherit_publications
        inherit_publications(previous.id, task_id, {s.step_name for s in request.steps[first:]})
        verify_task_outputs(ctx.artifacts, checkpoint)
        if ctx.artifacts:
            share_outputs(task_id, (a.ref.path for a in ctx.artifacts if a.role == "output"))
        return spec, checkpoint

    def can_reuse(self, spec: dict | None) -> bool:
        if not spec or spec.get("format") != "mediaflow-execution-v1":
            return False
        originals = spec.get("original_refs", {})
        try:
            if any(Path(path).is_file() for path in spec.get("missing_inputs", [])):
                return False
            for identity in spec["inputs"]:
                original = None if identity.get("inline") else originals.get(identity["path"])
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
    if paths:
        recorded = {str(Path(item["path"]).resolve()) for item in (
            *spec["inputs"], *(checkpoint or {}).get("artifact_identities", []))}
        if untracked := paths - recorded:
            raise ConflictError("Required input has no recorded version. Resubmit with the file available.",
                                code="task_input_changed", details={"path": sorted(untracked)[0]})
    for identity in spec["inputs"]:
        if paths is None or str(Path(identity["path"]).resolve()) in paths:
            verify_identity(identity)
    if checkpoint:
        for identity in checkpoint.get("artifact_identities", []):
            if paths is None or str(Path(identity["path"]).resolve()) in paths:
                verify_identity(identity)
