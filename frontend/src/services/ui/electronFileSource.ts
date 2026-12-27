import type { ElectronFile } from "../../types/electron";
import type { MediaReference } from "./mediaReference";

export type ElectronFileSource =
  | "file-selection"
  | "file-drop"
  | "pending_file"
  | "transcriber_snapshot"
  | "task_navigation"
  | "unknown";

export function attachElectronFileSource<T extends ElectronFile>(
  file: T,
  source: ElectronFileSource,
): T {
  return {
    ...file,
    // Native File fields are prototype accessors, absent from the spread.
    name: file.name,
    path: file.path,
    type: file.type,
    size: file.size,
    __mediaflow_source: source,
  };
}

export function toNavigationFileSource(reference?: MediaReference | null): ElectronFileSource {
  if (reference?.origin === "task") {
    return "task_navigation";
  }
  return "pending_file";
}
