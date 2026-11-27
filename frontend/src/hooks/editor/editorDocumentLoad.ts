import { useEditorStore } from "../../stores/editorStore";
import { useSyncExternalStore } from 'react';
import type { EditorPreviewProgress } from '../../types/generatedApi';
import type { MediaReference } from '../../services/ui/mediaReference';

let latestLoad = 0;
let cancelActiveLoad: (() => void) | null = null;
export type PreviewPreparation = EditorPreviewProgress & { name: string };
let preparation: PreviewPreparation | null = null;
const preparationListeners = new Set<() => void>();
const subscribePreparation = (listener: () => void) => {
  preparationListeners.add(listener);
  return () => preparationListeners.delete(listener);
};
const getPreparation = () => preparation;
function publishPreparation(value: PreviewPreparation | null) {
  preparation = value;
  preparationListeners.forEach(listener => listener());
}
export function useEditorPreviewPreparation() {
  return useSyncExternalStore(subscribePreparation, getPreparation, getPreparation);
}
export function cancelEditorDocumentLoad() { cancelActiveLoad?.(); }

export function captureEditorDocumentVersion() {
  const { documentSession, revisionClock } = useEditorStore.getState();
  return () => {
    const current = useEditorStore.getState();
    return current.documentSession === documentSession && current.revisionClock === revisionClock;
  };
}

export function beginEditorAsyncOperation() {
  const isDocumentCurrent = captureEditorDocumentVersion();
  const controller = new AbortController();
  const isCurrent = () => !controller.signal.aborted && isDocumentCurrent();
  const unsubscribe = useEditorStore.subscribe(() => {
    if (!isCurrent()) controller.abort();
  });
  return { isCurrent, signal: controller.signal, finish: unsubscribe,
    cancel: () => { controller.abort(); unsubscribe(); } };
}

// Shared by file pickers, navigation and session recovery. A result may only
// replace the exact document version for which its input was accepted.
export function beginEditorDocumentLoad() {
  cancelActiveLoad?.();
  const operation = ++latestLoad;
  const controller = new AbortController();
  const { documentSession, revisionClock, document } = useEditorStore.getState();
  const isCurrent = () => {
    const current = useEditorStore.getState();
    return !controller.signal.aborted && operation === latestLoad
      && current.documentSession === documentSession
      && current.revisionClock === revisionClock
      && current.document.revision === document.revision
      && current.document.documentId === document.documentId;
  };
  const finish = () => {
    unsubscribe();
    if (operation === latestLoad) {
      cancelActiveLoad = null;
      if (preparation) publishPreparation(null);
    }
  };
  const cancel = () => { controller.abort(); finish(); };
  const unsubscribe = useEditorStore.subscribe(() => { if (!isCurrent()) cancel(); });
  cancelActiveLoad = cancel;
  return Object.assign(isCurrent, {
    signal: controller.signal,
    finish,
    cancel,
    preparePreview: (video: MediaReference) => {
      if (isCurrent()) publishPreparation({ name: video.name, phase: 'probing', progress: 0 });
      return (progress: EditorPreviewProgress) => {
        if (isCurrent()) publishPreparation({ name: video.name, ...progress });
      };
    },
  });
}
