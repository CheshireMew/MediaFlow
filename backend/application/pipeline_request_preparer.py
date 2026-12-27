from backend.models.pipeline_contracts import PipelineRequest


class PipelineRequestPreparer:
    """Downloads are published through the workspace regardless of the client directory."""

    def prepare(self, request: PipelineRequest) -> PipelineRequest:
        downloads = [step for step in request.steps if step.step_name == "download"]
        if not any(step.params.output_dir is not None for step in downloads):
            return request
        prepared = request.model_copy(deep=True)
        for step in prepared.steps:
            if step.step_name == "download":
                step.params.output_dir = None
        return prepared
