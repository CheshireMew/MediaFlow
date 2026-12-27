import { verifyMediaSource } from "../../services/ui/mediaIdentity";
import { useCallback, useEffect } from "react";

import { useOperationScope } from "../useOperationScope";
import { isDesktopRuntime } from "../../services/domain";
import type { ElectronFile } from "../../types/electron";
import { fileService } from "../../services/fileService";
import {
  normalizeMediaReference,
  type MediaReference,
  toElectronFile,
} from "../../services/ui/mediaReference";
import {
  attachElectronFileSource,
  toNavigationFileSource,
} from "../../services/ui/electronFileSource";
import {
  NavigationService,
  type NavigationPayload,
  resolveNavigationMediaPayload,
} from "../../services/ui/navigation";
import {
  consumePendingMediaNavigation,
  clearPendingMediaNavigation,
  readPendingMediaNavigation,
} from "../../services/ui/pendingMediaNavigation";

export function useTranscriberNavigation(params: {
  setFile: (file: ElectronFile | null) => void;
  setResult: (value: null) => void;
  setCurrentTranscriptionTaskId: (taskId: string | null) => void;
}) {
  const { setFile, setResult, setCurrentTranscriptionTaskId } = params;

  const beginNavigation = useOperationScope(setFile);
  const applyNavigationPayload = useCallback(
    async (videoRef: MediaReference, taskId?: string) => {
      const operation = beginNavigation();
      const resolvedVideoPath = videoRef.path;
      let fileSize = 0;
      if (isDesktopRuntime()) {
        try {
          videoRef = await verifyMediaSource(videoRef);
          fileSize = videoRef.size ?? await fileService.getFileSize(resolvedVideoPath);
        } catch (error) {
          console.warn("[Transcriber] Media check failed:", error);
          return;
        }
      }

      if (!operation.isCurrent()) return;
      operation.finish();
      setCurrentTranscriptionTaskId(taskId ?? null);
      setResult(null);
      setFile(
        attachElectronFileSource(
          toElectronFile(
            normalizeMediaReference(
              { ...videoRef, size: fileSize },
            )!,
          ),
          toNavigationFileSource(videoRef),
        ),
      );
    },
    [beginNavigation, setCurrentTranscriptionTaskId, setFile, setResult],
  );

  const consumeNavigation = useCallback(
    async (payload?: NavigationPayload | null) => {
      const { videoRef } = resolveNavigationMediaPayload(payload);
      if (!videoRef) return;
      await applyNavigationPayload(videoRef, payload?.task_id);
    },
    [applyNavigationPayload],
  );

  useEffect(() => {
    const pending = readPendingMediaNavigation();
    if (pending?.target === "transcriber" && resolveNavigationMediaPayload(pending).videoRef) {
      void consumeNavigation(pending).finally(() => {
        clearPendingMediaNavigation();
      });
    }

    return NavigationService.subscribe((detail) => {
      if (detail.destination === "transcriber") {
        void consumeNavigation(detail.payload).then(() => {
          consumePendingMediaNavigation(detail.payload);
        });
      }
    });
  }, [consumeNavigation]);
}
