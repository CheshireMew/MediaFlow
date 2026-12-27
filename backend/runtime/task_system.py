"""Composition root for the task subsystem; collaborators never receive its facade."""
from backend.services.task_admission import TaskAdmission
from backend.services.task_command_coordinator import TaskCommandCoordinator
from backend.services.task_control_service import TaskControlService
from backend.services.task_lifecycle_coordinator import TaskLifecycleCoordinator
from backend.services.task_manager import TaskManager
from backend.services.task_progress_coordinator import TaskProgressCoordinator
from backend.services.task_queue_runner import TaskQueueCallbacks, TaskQueueRunner
from backend.services.task_state_store import TaskStateStore


def build_task_system(*, repository, event_publisher, queue_view, runtime_state, work_registry=None):
    state = TaskStateStore(repository=repository, event_publisher=event_publisher,
                           queue_view=queue_view, runtime_state=runtime_state)
    queue = TaskQueueRunner(runtime_state)
    progress = TaskProgressCoordinator(state)
    state.drain_progress = progress.drain_threadsafe_updates
    controls = TaskControlService(state=state, queue_runner=queue, runtime_state=runtime_state)
    queue_access = TaskQueueCallbacks(
        get_task=state.get_task,
        get_stop_request=controls.get_stop_request,
        clear_stop_request=controls.clear_stop_request,
        mark_controlled_stop=controls.mark_controlled_stop,
        begin_task_execution=lambda task_id, execution: state.begin_task_execution(task_id, execution, queue.is_current),
        update_task=state.update_task,
    )

    def start_workers():
        event_publisher.start()
        queue.start(queue_access)

    lifecycle = TaskLifecycleCoordinator(
        repository=repository, event_publisher=event_publisher,
        get_tasks=lambda: state.tasks, merge_tasks=state.merge_tasks,
        get_snapshot=state.queries.get_tasks_snapshot, start_workers=start_workers,
        after_load=state.maintain_history,
    )
    commands = TaskCommandCoordinator(state=state, queue_runner=queue, controls=controls)
    return TaskManager(state=state, queue_runner=queue, progress=progress,
                       control_service=controls, lifecycle=lifecycle, commands=commands,
                       admission=TaskAdmission(state, queue, controls, commands),
                       repository=repository, event_publisher=event_publisher, work_registry=work_registry)
