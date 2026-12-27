import type { Task } from "../../types/task";

export type TaskSocketMessage =
  | { type: "snapshot"; tasks: Task[]; stream_id: string; sequence: number }
  | { type: "update"; task: Task; stream_id: string; sequence: number }
  | { type: "queue_positions"; positions: Record<string, number>; stream_id: string; sequence: number }
  | { type: "delete"; task_id: string; revision: number; stream_id: string; sequence: number }
  | { type: "merge"; tasks: Task[] }
  | { type: "history"; stream_id?: string; tasks: Task[]; knownRevisions: Record<string, number> }
  | { type: "merge_one"; task: Task };

export function isTaskSocketMessage(value: unknown): value is Extract<
  TaskSocketMessage,
  { sequence: number }
> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const message = value as Record<string, unknown>;
  if (
    typeof message.stream_id !== "string" ||
    typeof message.sequence !== "number" ||
    !Number.isSafeInteger(message.sequence) ||
    message.sequence < 1
  ) {
    return false;
  }
  if (message.type === "snapshot") {
    return Array.isArray(message.tasks);
  }
  if (message.type === "update") {
    return Boolean(message.task && typeof message.task === "object");
  }
  if (message.type === "queue_positions") {
    if (!message.positions || typeof message.positions !== "object" || Array.isArray(message.positions)) {
      return false;
    }
    return Object.values(message.positions).every(
      (position) =>
        typeof position === "number"
        && Number.isSafeInteger(position)
        && position >= 1,
    );
  }
  if (message.type === "delete") {
    return (
      typeof message.task_id === "string" &&
      typeof message.revision === "number" &&
      Number.isSafeInteger(message.revision) &&
      message.revision >= 0
    );
  }
  return false;
}
