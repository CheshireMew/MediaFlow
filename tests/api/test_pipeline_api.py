from backend.application.pipeline_request_preparer import PipelineRequestPreparer
from backend.models.pipeline_contracts import PipelineRequest


def prepare(payload: dict) -> dict:
    request = PipelineRequest.model_validate(payload)
    prepared = PipelineRequestPreparer().prepare(request)
    assert request == PipelineRequest.model_validate(payload)
    return prepared.model_dump(mode="json")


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


def test_duplicate_steps_are_rejected_before_submission(isolated_api_client):
    step = {"step_name": "download", "params": {"url": "https://example.invalid/video"}}
    response = isolated_api_client.post("/api/v1/pipeline/run", json={"steps": [step, step]})
    assert response.status_code == 422
    assert not isolated_api_client.get("/api/v1/tasks/").json()


def test_new_download_requests_do_not_silently_ignore_overrides(isolated_api_client):
    for key in ("output_dir", "output_filename", "format"):
        params = {"url": "https://example.invalid/file", key: "ignored"}
        response = isolated_api_client.post("/api/v1/pipeline/run", json={"steps": [
            {"step_name": "download", "params": params}]})
        assert response.status_code == 400 and "workspace" in response.json()["message"]
