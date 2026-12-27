from typing import Any, Literal
from uuid import NAMESPACE_URL, uuid5

from pydantic import BaseModel, ConfigDict, Field, model_validator

from backend.models.task_result_contracts import (
    PipelineOutputs,
    TaskExecutionTraceItem,
)


class MediaReference(BaseModel):
    path: str
    name: str
    size: int | None = None
    file_version: str | None = None
    type: str | None = None
    media_id: str | None = None
    media_kind: str | None = None
    role: str | None = None
    origin: str | None = None
    source_path: str | None = None


class TaskArtifact(BaseModel):
    kind: Literal["video", "audio", "subtitle", "image", "file"]
    role: Literal["input", "output", "context"]
    ref: MediaReference
    producer_step: str | None = None


def clip_reference(ref: MediaReference, source: str | None) -> MediaReference:
    # The editor also uses media_id as a document key. Published paths include
    # the batch directory, so a restored clip keeps its ID across restarts.
    media_id = ref.media_id or f"clip_export:{uuid5(NAMESPACE_URL, ref.path).hex}"
    return ref.model_copy(update={"media_id": media_id, "source_path": source or ref.source_path})


def upgrade_clip_timeline(outputs: dict, artifacts: list[TaskArtifact]) -> dict:
    clips = dict(outputs["clip_export"])
    source = clips.pop("source_path", None)
    videos = {item.ref.path: item for item in artifacts
              if item.producer_step == "clip_export" and item.kind == "video" and item.role == "output"}
    timeline = []
    for row in clips.get("timeline", ()):
        entry = dict(row)
        item = videos.get(entry.pop("output_path", None))
        if item is None:
            raise ValueError("Missing clip artifact in checkpoint")
        item.ref = clip_reference(item.ref, source)
        timeline.append({**entry, "artifact_id": item.ref.media_id})
    return {**outputs, "clip_export": {**clips, "timeline": timeline}}


class TaskResult(BaseModel):
    """Canonical persisted and wire result for every task."""

    model_config = ConfigDict(extra="forbid")

    success: bool
    artifacts: list[TaskArtifact] = Field(default_factory=list)
    outputs: PipelineOutputs = Field(default_factory=PipelineOutputs)
    execution_trace: list[TaskExecutionTraceItem] = Field(default_factory=list)
    error: str | None = None
    error_code: str | None = Field(default=None, exclude=True)  # Forwarded via task message_params.

    @model_validator(mode="after")
    def enforce_artifact_boundary(self):
        if any(artifact.role != "output" for artifact in self.artifacts):
            raise ValueError("TaskResult artifacts must use the output role")

        clips = self.outputs.clip_export
        if clips and clips.timeline:
            actual = [item.ref.media_id for item in self.artifacts
                      if item.kind == "video" and item.role == "output" and item.producer_step == "clip_export"]
            expected = {row.artifact_id for row in clips.timeline}
            if not (len(clips.timeline) == clips.count == len(expected) == len(actual) and expected == set(actual)):
                raise ValueError("Clip timeline must reference each exported video exactly once")

        media_path_keys = {
            "video_path",
            "audio_path",
            "subtitle_path",
            "srt_path",
            "image_path",
            "png_path",
            "json_path",
            "output_path",
            "media_path",
            "input_path",
            "source_path",
            "original_path",
            "context_path",
            "watermark_path",
        }

        def contains_media_key(value: Any) -> bool:
            if isinstance(value, dict):
                for key, item in value.items():
                    lowered_key = str(key).lower()
                    if (
                        lowered_key.endswith("_ref")
                        or lowered_key.endswith("_refs")
                        or lowered_key in media_path_keys
                        or (
                            lowered_key.endswith("_paths")
                            and lowered_key.removesuffix("s") in media_path_keys
                        )
                    ):
                        return True
                    if contains_media_key(item):
                        return True
            elif isinstance(value, list):
                return any(contains_media_key(item) for item in value)
            return False

        if contains_media_key(self.outputs.model_dump(mode="json")):
            raise ValueError("TaskResult media references belong in artifacts, not outputs")
        return self
