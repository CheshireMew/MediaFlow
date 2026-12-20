from backend.application.pipeline_request_preparer import PipelineRequestPreparer
from backend.models.pipeline_contracts import PipelineRequest
from backend.services.settings_manager import UserSettings


def prepare(
    payload: dict,
    *,
    default_download_path: str | None = "E:/Downloads",
) -> dict:
    request = PipelineRequest.model_validate(payload)
    settings = UserSettings(
        default_download_path=default_download_path,
        auto_execute_flow=True,
    )
    return PipelineRequestPreparer().prepare(request, settings).model_dump(mode="json")


def test_prepare_pipeline_request_ignores_legacy_download_default():
    payload = prepare(
        {
            "pipeline_id": "downloader_tool",
            "task_name": "demo",
            "steps": [
                {
                    "step_name": "download",
                    "params": {
                        "url": "https://example.com/video",
                        "download_subs": True,
                        "resolution": "best",
                        "codec": "avc",
                    },
                }
            ],
        }
    )

    assert payload["steps"][0]["params"]["output_dir"] is None
    assert payload["steps"][0]["params"]["download_subs"] is True
    assert [step["step_name"] for step in payload["steps"]] == ["download"]


def test_prepare_pipeline_request_does_not_change_non_download_steps():
    payload = prepare(
        {
            "pipeline_id": "transcriber_tool",
            "steps": [
                {
                    "step_name": "transcribe",
                    "params": {
                        "audio_ref": {"path": "E:/demo.mp4", "name": "demo.mp4"},
                        "model": "small",
                        "device": "cpu",
                    },
                }
            ],
        }
    )

    assert payload["steps"][0]["step_name"] == "transcribe"
    assert payload["steps"][0]["params"]["model"] == "small"


def test_prepare_pipeline_request_clears_explicit_download_directory_for_workspace_publication():
    payload = prepare(
        {
            "steps": [
                {
                    "step_name": "download",
                    "params": {
                        "url": "https://example.com/video",
                        "output_dir": "D:/Explicit",
                    },
                }
            ]
        }
    )
    assert payload["steps"][0]["params"]["output_dir"] is None
    assert payload["steps"][0]["params"]["url"] == "https://example.com/video"


def test_prepare_pipeline_request_uses_contract_defaults_without_user_settings():
    payload = prepare(
        {
            "steps": [
                {
                    "step_name": "synthesize",
                    "params": {
                        "video_ref": {"path": "E:/demo.mp4", "name": "demo.mp4"},
                        "options": {"skip_subtitles": True},
                    },
                }
            ]
        },
    )

    options = payload["steps"][0]["params"]["options"]
    assert options["skip_subtitles"] is True
    assert options["trim_start"] == 0
    assert options["trim_end"] == 0
