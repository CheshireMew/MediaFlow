import { mediaPathKey, sameMediaPath } from "../../services/ui/mediaReference";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import type { SubtitleSegment } from "../../types/task";
import { isDesktopRuntime } from "../../services/domain";
import { useEditorStore } from "../../stores/editorStore";
import { fileService } from "../../services/fileService";
import { mediaReferenceFromPath } from "../../services/ui/mediaReference";
import { serializeEditorSubtitles } from "./editorFileHelpers";
import { toast } from "../../utils/toast";
import type { TextFileWriteResult } from "../../contracts/desktopFileSystemContract";

let nextSaveOperation = 0;
const writesByPath = new Map<string, Promise<unknown>>();
const latestWriteByPath = new Map<string, number>();
let activeSaves = 0;

async function writeSubtitleInOrder(path: string, operation: number, publish: () => Promise<TextFileWriteResult>) {
  const key = mediaPathKey(path);
  if (operation < (latestWriteByPath.get(key) ?? 0)) return false;
  latestWriteByPath.set(key, operation);
  const previous = writesByPath.get(key) ?? Promise.resolve();
  const write = previous.catch(() => {}).then(publish);
  writesByPath.set(key, write);
  try {
    return await write;
  } finally {
    if (writesByPath.get(key) === write) writesByPath.delete(key);
  }
}

export function useEditorSubtitleActions() {
  const { t } = useTranslation("editor");
  const document = useEditorStore((state) => state.document);
  const session = useEditorStore((state) => state.documentSession);
  const markDocumentSaved = useEditorStore((state) => state.markDocumentSaved);

  const saveSnapshot = useCallback(
    async (regionsToSave: SubtitleSegment[], saveAs = false) => {
      const { video, subtitle } = document;
      const snapshot = { session, revision: document.revision, operation: ++nextSaveOperation };
      const content = serializeEditorSubtitles(regionsToSave);
      let targetPath = subtitle?.path || video?.path.replace(/\.[^.]+$/, ".srt") || "subtitles.srt";
      let selectedVersion: string | null = null;

      if (saveAs || !subtitle) {
        if (isDesktopRuntime()) {
          const result = await fileService.showSaveDialog({
            defaultPath: targetPath,
            filters: [{ name: t("document.subtitleFileFilter"), extensions: ["srt"] }],
          });

          if (!result.canceled && result.filePath) {
            targetPath = result.filePath;
            selectedVersion = (await fileService.readFileSnapshot(targetPath))?.version ?? null;
          } else {
            return false;
          }
        }
      }

      if (isDesktopRuntime()) {
        try {
          const didWrite = await writeSubtitleInOrder(
            targetPath,
            snapshot.operation,
            async () => {
              const current = useEditorStore.getState();
              const sameDocument = current.documentSession === session && sameMediaPath(current.document.subtitle?.path, targetPath);
              let expectedVersion = saveAs || !subtitle
                ? selectedVersion
                : sameDocument ? current.document.subtitleVersion : document.subtitleVersion;
              // Legacy workspaces have no disk version. Adopt it on their
              // first explicit Save without replacing the recovered draft.
              if (!saveAs && subtitle && expectedVersion === null) {
                expectedVersion = (await fileService.readFileSnapshot(targetPath))?.version ?? null;
              }
              const result = await fileService.writeFileIfUnchanged(targetPath, content, expectedVersion);
              if (result.status === "saved") {
                const subtitleRef = mediaReferenceFromPath(targetPath);
                if (!subtitleRef) throw new Error(`Invalid subtitle path: ${targetPath}`);
                markDocumentSaved(subtitleRef, { ...snapshot, diskVersion: result.version });
              }
              return result;
            },
          );
          if (didWrite === false) {
            throw new Error(`Failed to write subtitle file: ${targetPath}`);
          }
          if (didWrite.status === "conflict") {
            toast.warning(t("document.externalChange"));
            return false;
          }
          if (didWrite.status === "error") throw new Error(didWrite.message);
          return targetPath;
        } catch (error) {
          console.error("[EditorIO] Failed to save subtitle file", error);
          throw error;
        }
      }

      console.warn("Saving not supported in browser mode (yet)");
      return false;
    },
    [document, session, markDocumentSaved, t],
  );

  const saveSubtitleFile = useCallback(async (regions: SubtitleSegment[], saveAs = false) => {
    activeSaves += 1;
    try {
      return await saveSnapshot(regions, saveAs);
    } finally {
      activeSaves -= 1;
      if (activeSaves === 0) latestWriteByPath.clear();
    }
  }, [saveSnapshot]);

  return { saveSubtitleFile };
}
