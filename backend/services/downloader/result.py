import uuid

from backend.models.media_contracts import TaskResult
from backend.models.task_result_contracts import DownloadOutput, PipelineOutputs

from .artifacts import DownloadArtifacts


def build_download_result(artifacts: DownloadArtifacts, *, task_id: str | None,
                          title: str, duration: float, source_url: str) -> TaskResult:
    return TaskResult(
        success=True,
        artifacts=artifacts.to_artifacts(),
        outputs=PipelineOutputs(
            download=DownloadOutput(
                id=task_id or str(uuid.uuid4()),
                title=title,
                duration=duration,
                filename=artifacts.media_path.name,
                source_url=source_url,
                warnings=list(artifacts.warnings),
                recovery_strategies=[
                    item["strategy"]
                    for item in artifacts.recovery
                    if "strategy" in item
                ],
            )
        ),
    )
