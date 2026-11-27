import { useTranslatorStore } from "../../stores/translatorStore";

let latestLoad = 0;

export function captureTranslatorDocumentVersion() {
  const { sourceFileRef, sourceSegments, targetSegments } = useTranslatorStore.getState();
  return () => {
    const current = useTranslatorStore.getState();
    return current.sourceFileRef === sourceFileRef
      && current.sourceSegments === sourceSegments
      && current.targetSegments === targetSegments;
  };
}

export function beginTranslatorDocumentLoad() {
  const operation = ++latestLoad;
  const isCurrent = captureTranslatorDocumentVersion();
  return {
    isCurrent: () => operation === latestLoad && isCurrent(),
    isLatest: () => operation === latestLoad,
  };
}
