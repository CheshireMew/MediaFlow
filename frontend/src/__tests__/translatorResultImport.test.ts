import { expect, test } from "vitest";
import { useTranslatorStore, type TranslatorTaskResult } from "../stores/translatorStore";

test("task import publishes its result, references and identity atomically and preserves later manual edits", () => {
  useTranslatorStore.setState({ appliedTaskResult: null, targetSegments: [], sourceFileRef: null });
  const observed: Array<{ key: string | null; text: string | undefined; path: string | undefined }> = [];
  const unsubscribe = useTranslatorStore.subscribe(state => {
    observed.push({ key: state.appliedTaskResult, text: state.targetSegments[0]?.text,
      path: state.targetSubtitleRef?.path });
  });
  const result: TranslatorTaskResult = {
    key: "task:7", taskId: "task", mode: "standard", language: "SimplifiedChinese",
    segments: [{ id: "1", start: 0, end: 1, text: "machine" }],
    sourceSubtitleRef: { path: "E:/source.srt", name: "source.srt" },
    targetSubtitleRef: { path: "E:/translated.srt", name: "translated.srt" },
  };
  try {
    useTranslatorStore.getState().applyTaskResult(result);
    expect(observed).toEqual([{ key: "task:7", text: "machine", path: "E:/translated.srt" }]);
    useTranslatorStore.getState().updateTargetSegment(0, "manual");
    useTranslatorStore.getState().setTargetLang("Japanese");
    expect(useTranslatorStore.getState().resultLanguage).toBe("SimplifiedChinese");
    const count = observed.length;
    useTranslatorStore.getState().applyTaskResult(result);
    expect(observed).toHaveLength(count);
    expect(useTranslatorStore.getState().targetSegments[0].text).toBe("manual");
    useTranslatorStore.getState().applyTaskResult({ ...result, key: "task:8" });
    expect(observed.at(-1)).toEqual({ key: "task:8", text: "machine", path: "E:/translated.srt" });
  } finally {
    unsubscribe();
  }
});
