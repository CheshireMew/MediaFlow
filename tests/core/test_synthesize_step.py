from pathlib import Path
from unittest.mock import AsyncMock, MagicMock

import pytest
from pydantic import ValidationError

from backend.core.context import PipelineContext
from backend.application.pipeline_steps.synthesize import SynthesizeStep
from backend.models.media_contracts import MediaReference
from backend.models.pipeline_contracts import PipelineStepRequest, SynthesizeParams


@pytest.mark.asyncio
async def test_synthesize_step_derives_watermark_path_only_for_ffmpeg_adapter(tmp_path):
    synthesis = MagicMock()
    target = tmp_path / "source_synthesized.mp4"
    synthesis.synthesize.side_effect = lambda **kwargs: Path(kwargs["output_path"]).write_bytes(b"rendered")
    context = PipelineContext()
    context.set_media(
        "video_ref",
        MediaReference(path="D:/media/source.mp4", name="source.mp4"),
        kind="video",
        role="input",
        track_artifact=False,
    )
    context.set_media(
        "subtitle_ref",
        MediaReference(path="D:/media/source.srt", name="source.srt"),
        kind="subtitle",
        role="input",
        track_artifact=False,
    )
    params = SynthesizeParams(
        output_ref=MediaReference(path=str(target), name=target.name),
        watermark_ref=MediaReference(
            path="D:/media/watermark.png",
            name="watermark.png",
            media_kind="image",
        )
    ).model_dump(mode="json")

    await SynthesizeStep(
        synthesis=synthesis,
        task_manager=AsyncMock(),
    ).execute(context, params)

    synthesis.synthesize.assert_called_once()
    call = synthesis.synthesize.call_args
    assert call.kwargs["watermark_path"] == "D:/media/watermark.png"
    assert Path(context.get_media("video_ref").path) == target
    assert target.read_bytes() == b"rendered"


def test_pipeline_synthesize_rejects_legacy_watermark_path():
    with pytest.raises(ValidationError, match="watermark_path"):
        PipelineStepRequest(
            step_name="synthesize",
            params={"watermark_path": "D:/media/legacy.png"},
        )
