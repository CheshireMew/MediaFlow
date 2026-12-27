from backend.application.clip_export_service import export_clips
from backend.application.pipeline_steps.base import PipelineStep
from backend.core.context import PipelineContext
from backend.models.editor_contracts import ClipExportRequest
from backend.models.media_contracts import TaskArtifact, clip_reference
from backend.models.task_result_contracts import ClipExportOutput, ClipTimeline


class ClipExportStep(PipelineStep):
    resume_policy = "atomic_publish"

    def __init__(self, *, video_synthesis, task_manager):
        self._video_synthesis = video_synthesis
        super().__init__(task_manager=task_manager)

    @property
    def name(self) -> str:
        return "clip_export"

    async def execute(
        self,
        ctx: PipelineContext,
        params: dict,
        task_id: str | None = None,
    ) -> None:
        runtime = self.step_runtime(ctx, task_id)
        request = ClipExportRequest.model_validate(params)
        exported = await runtime.run_blocking(
            lambda: export_clips(
                task_id=task_id,
                video_synthesis=self._video_synthesis,
                video_ref=request.video_ref,
                segments=request.segments,
                render_mode=request.render_mode,
                srt_ref=request.srt_ref,
                watermark_ref=request.watermark_ref,
                options=request.options,
                output_dir=request.output_dir,
                progress_callback=runtime.build_progress_callback(),
            )
        )
        timeline = []
        for segment, media_ref in zip(request.segments, exported, strict=True):
            media_ref = clip_reference(media_ref, request.video_ref.path)
            timeline.append(ClipTimeline(
                segment_id=segment.id, artifact_id=media_ref.media_id,
                source_start=segment.start, source_end=segment.end,
            ))
            ctx.add_artifact(
                TaskArtifact(kind="video", role="output", ref=media_ref)
            )
        ctx.publish_clip_export(ClipExportOutput(
            count=len(exported),
            source_version=request.video_ref.file_version, timeline=timeline,
        ))
