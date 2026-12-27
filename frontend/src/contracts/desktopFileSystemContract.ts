export const DESKTOP_FILE_SYSTEM_CHANNELS = {
  openFile: "dialog:openFile",
  saveFileDialog: "dialog:saveFile",
  selectDirectory: "dialog:selectDirectory",
  readTextFile: "fs:readTextFile",
  writeTextFile: "fs:writeTextFile",
  readTextFileSnapshot: "fs:readTextFileSnapshot",
  writeTextFileIfUnchanged: "fs:writeTextFileIfUnchanged",
  inspectMedia: "fs:inspectMedia",
  getFileSize: "fs:getFileSize",
  rememberRendererFile: "fs:rememberRendererFile",
  readWorkspaceState: "workspace:readState",
  writeWorkspaceState: "workspace:writeState",
} as const;

export type TextFileSnapshot = { content: string; version: string };
export type TextFileWriteResult =
  | { status: "saved"; version: string }
  | { status: "conflict" }
  | { status: "error"; message: string };

export type SaveFileDialogRequest = {
  title?: string;
  defaultPath?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
};

export type SelectDirectoryRequest = {
  access: "read" | "write";
};

export type SaveFileDialogResult =
  | { canceled: true; filePath: null }
  | { canceled: false; filePath: string };
