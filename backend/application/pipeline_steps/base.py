from abc import ABC, abstractmethod
from typing import ClassVar, Literal

from backend.core.context import PipelineContext
from backend.core.task_runtime import TaskRuntimeContext

ResumePolicy = Literal["idempotent", "replace_output", "atomic_publish"]
RESUME_POLICIES: frozenset[str] = frozenset(
    {"idempotent", "replace_output", "atomic_publish"}
)

class PipelineStep(ABC):
    """Abstract base class for all pipeline steps."""

    resume_policy: ClassVar[ResumePolicy]
    
    def __init__(self, *, task_manager=None):
        self._task_manager = task_manager

    def step_runtime(self, ctx: PipelineContext, task_id: str | None) -> TaskRuntimeContext:
        if ctx.active_step_name != self.name:
            ctx.begin_step(self.name)
        return TaskRuntimeContext(
            task_id, task_manager=self._task_manager, progress_transform=ctx.project_step_progress,
        )

    @property
    @abstractmethod
    def name(self) -> str:
        """The unique name of the step (e.g., 'download')."""

    @abstractmethod
    async def execute(self, ctx: PipelineContext, params: dict, task_id: str | None = None):
        """
        Execute the step logic.
        :param ctx: Shared pipeline context
        :param params: Step-specific parameters
        :param task_id: (Optional) Task ID for reporting progress
        """
