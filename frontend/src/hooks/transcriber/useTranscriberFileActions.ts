import { getDesktopApi } from "../../services/desktop";
import { useCallback, useRef } from "react";

import { isDesktopRuntime } from "../../services/domain";
import type { ElectronFile } from "../../types/electron";
import { fileService } from "../../services/fileService";
import { normalizeMediaReference, sameMediaPath, toElectronFile } from "../../services/ui/mediaReference";
import { attachElectronFileSource } from "../../services/ui/electronFileSource";
import {
  buildHtmlFileAccept,
  fileMatchesOpenDialogProfile,
} from "../../contracts/openFileContract";

type OpenedElectronFile = {
  path: string;
  name: string;
  size: number;
};

type UseTranscriberFileActionsParams = {
  file: ElectronFile | null;
  setFile: (file: ElectronFile | null) => void;
  setResult: (value: null) => void;
  setCurrentTranscriptionTaskId: (taskId: string | null) => void;
};

export function useTranscriberFileActions({
  file,
  setFile,
  setResult,
  setCurrentTranscriptionTaskId,
}: UseTranscriberFileActionsParams) {
  const fileProfile = "transcriber-media" as const;

  const generation = useRef(0);
  const clearResultAndSetFile = useCallback(
    (nextFile: ElectronFile | null) => {
      ++generation.current;
      const pathChanged = nextFile?.path !== file?.path && !sameMediaPath(nextFile?.path, file?.path);
      if (pathChanged || nextFile?.size !== file?.size || nextFile?.file_version !== file?.file_version) {
        setResult(null);
        setCurrentTranscriptionTaskId(null);
      }
      setFile(nextFile);
    },
    [file?.path, file?.size, file?.file_version, setCurrentTranscriptionTaskId, setFile, setResult],
  );

  const handleFileDrop = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault();
      const droppedFile = e.dataTransfer.files[0];
      if (droppedFile && fileMatchesOpenDialogProfile(droppedFile, fileProfile)) {
        if (isDesktopRuntime()) {
          try {
            const path = fileService.getPathForFile(droppedFile);
            const { name, size, type } = droppedFile;
            const operation = ++generation.current;
            const inspect = getDesktopApi()?.inspectMedia;
            const stat = inspect ? await inspect(path) : null;
            if (generation.current !== operation || (inspect && !stat)) return;
            const ref = normalizeMediaReference({ path, name, size, type, ...stat });
            if (ref) clearResultAndSetFile(attachElectronFileSource(toElectronFile(ref), "file-drop"));
          } catch (err) {
            console.warn("Failed to get path via electronAPI:", err);
          }
          return;
        }
        clearResultAndSetFile(
          attachElectronFileSource(droppedFile as ElectronFile, "file-drop"),
        );
      }
    },
    [clearResultAndSetFile],
  );

  const handleFileSelect = useCallback(async () => {
    if (isDesktopRuntime()) {
      const fileData = (await fileService.openFile({
        profile: fileProfile,
      })) as OpenedElectronFile | null;
      if (fileData?.path) {
        clearResultAndSetFile(
          attachElectronFileSource(
            toElectronFile(
              normalizeMediaReference(fileData)!,
            ),
            "file-selection",
          ),
        );
      }
      return;
    }

    const input = document.createElement("input");
    input.type = "file";
    input.accept = buildHtmlFileAccept(fileProfile);
    input.onchange = (e) => {
      const files = (e.target as HTMLInputElement).files;
      const nextFile = files?.[0];
      if (nextFile && fileMatchesOpenDialogProfile(nextFile, fileProfile)) {
        clearResultAndSetFile(
          attachElectronFileSource(nextFile as ElectronFile, "file-selection"),
        );
      }
    };
    input.click();
  }, [clearResultAndSetFile]);

  return {
    setFile: clearResultAndSetFile,
    onFileDrop: handleFileDrop,
    onFileSelect: handleFileSelect,
  };
}
