import { describe, expect, test, vi } from "vitest";
import { flushPersistenceForShutdown } from "../services/persistence/shutdownPersistence";
import { initializeWorkspaceState, resetWorkspaceStateForTests, readWorkspaceStateValue } from "../services/persistence/workspaceState";
import { useTranslatorStore } from "../stores/translatorStore";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { SegmentsTable } from "../components/translator/SegmentsTable";
import { installElectronMock } from "./testUtils/electronMock";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => {
      const tableStrings: Record<string, string> = {
        "table.noSourceSegment": "智能分割生成的新增目标段",
        "table.generatedSegment": "新增段",
        "table.targetLabel": "目标",
        "contextMenu.openSubtitleFolder": "打开字幕所在文件夹",
        "contextMenu.openSourceSubtitleFolder": "打开源语言字幕所在文件夹",
        "contextMenu.openTargetSubtitleFolder": "打开译文字幕所在文件夹",
      };
      return tableStrings[key] ?? fallback ?? key;
    },
  }),
}));

vi.mock("../components/translator/FileUploader", () => ({
  FileUploader: ({ onFileSelect }: { onFileSelect: (path: string) => void }) => (
    <button onClick={() => onFileSelect("demo.srt")}>upload</button>
  ),
}));

describe("Translator SegmentsTable", () => {
  test.each(["different text", "same text"])("discards old drafts on document replacement with %s", async (change) => {
    vi.useFakeTimers();
    const onUpdateTarget = vi.fn();
    const props = (text: string) => ({ sourceSegments: [{ id: "1", start: 0, end: 1, text }],
      targetSegments: [{ id: "1", start: 0, end: 1, text }], onUpdateTarget, onFileSelect: vi.fn() });
    try {
      const { rerender } = render(<SegmentsTable {...props("first")} />);
      const input = screen.getByRole("textbox");
      input.focus();
      fireEvent.change(input, { target: { value: "old draft" } });
      const next = change === "same text" ? "first" : "second";
      rerender(<SegmentsTable {...props(next)} />);
      await act(async () => { vi.advanceTimersByTime(400); });
      expect(onUpdateTarget).not.toHaveBeenCalled();
      expect(screen.getByRole("textbox")).toHaveValue(next);
    } finally {
      vi.useRealTimers();
    }
  });
  test("virtualizes large subtitle documents", () => {
    const sourceSegments = Array.from({ length: 5_000 }, (_, index) => ({
      id: String(index),
      start: index,
      end: index + 0.5,
      text: `source-${index}`,
    }));
    const targetSegments = sourceSegments.map((segment) => ({
      ...segment,
      text: `target-${segment.id}`,
    }));

    render(
      <SegmentsTable
        sourceSegments={sourceSegments}
        targetSegments={targetSegments}
        onUpdateTarget={() => {}}
        onFileSelect={() => {}}
      />,
    );

    expect(screen.getAllByRole("textbox").length).toBeLessThan(100);
    expect(screen.queryByDisplayValue("target-4999")).not.toBeInTheDocument();
  });

  test("immediate close persists a focused draft before its timer and reopens it", async () => {
    let persisted = "";
    installElectronMock({
      readWorkspaceState: vi.fn(async () => persisted),
      writeWorkspaceState: vi.fn(async (content: string) => {
        const delta = JSON.parse(content);
        const state = JSON.parse(persisted || "{}");
        for (const op of delta.operations) state[op.path[0]] = op.value;
        persisted = JSON.stringify(state);
        return true;
      }),
    });
    resetWorkspaceStateForTests();
    await initializeWorkspaceState();
    const sourceSegments = [{ id: "1", start: 0, end: 1, text: "A" }];
    const targetSegments = [{ ...sourceSegments[0], text: "初稿" }];
    useTranslatorStore.setState({ sourceSegments, targetSegments });
    render(<SegmentsTable sourceSegments={sourceSegments} targetSegments={targetSegments}
      onUpdateTarget={useTranslatorStore.getState().updateTargetSegment} onFileSelect={() => {}} />);
    const field = screen.getByDisplayValue("初稿");
    field.focus();
    fireEvent.change(field, { target: { value: "最后一笔" } });
    expect(await flushPersistenceForShutdown()).toBe(true);
    resetWorkspaceStateForTests();
    await initializeWorkspaceState();
    expect(useTranslatorStore.getState().targetSegments[0]?.text).toBe("最后一笔");
    expect(readWorkspaceStateValue("translator-storage")).toMatchObject({ targetSegments: [{ text: "最后一笔" }] });
  });

  test("keeps typing local until the edit is committed", () => {
    const onUpdateTarget = vi.fn();
    render(
      <SegmentsTable
        sourceSegments={[{ id: "1", start: 0, end: 1, text: "A" }]}
        targetSegments={[{ id: "1", start: 0, end: 1, text: "甲" }]}
        onUpdateTarget={onUpdateTarget}
        onFileSelect={() => {}}
      />,
    );

    const textarea = screen.getByDisplayValue("甲");
    fireEvent.change(textarea, { target: { value: "甲乙" } });
    expect(onUpdateTarget).not.toHaveBeenCalled();
    fireEvent.blur(textarea);
    expect(onUpdateTarget).toHaveBeenCalledWith(0, "甲乙");
  });

  test("renders intelligent-mode extra target segments even when source has fewer rows", () => {
    render(
      <SegmentsTable
        sourceSegments={[
          { id: "1", start: 0, end: 1, text: "A" },
        ]}
        targetSegments={[
          { id: "1", start: 0, end: 0.5, text: "甲" },
          { id: "2", start: 0.5, end: 1, text: "乙" },
        ]}
        onUpdateTarget={() => {}}
        onFileSelect={() => {}}
      />,
    );

    expect(screen.getByDisplayValue("甲")).toBeInTheDocument();
    expect(screen.getByDisplayValue("乙")).toBeInTheDocument();
    expect(screen.getByText("智能分割生成的新增目标段")).toBeInTheDocument();
  });

  test("opens the source subtitle folder from the source column context menu", () => {
    const electronMock = installElectronMock();

    render(
      <SegmentsTable
        sourceSegments={[{ id: "1", start: 0, end: 1, text: "A" }]}
        targetSegments={[]}
        onUpdateTarget={() => {}}
        onFileSelect={() => {}}
        sourceSubtitlePath="E:/subs/demo.srt"
        targetSubtitlePath="E:/subs/demo_ZH-CN.srt"
      />,
    );

    fireEvent.contextMenu(screen.getByText("A"));
    fireEvent.click(screen.getByRole("menuitem", { name: "打开源语言字幕所在文件夹" }));

    expect(electronMock.showInExplorer).toHaveBeenCalledWith("E:/subs/demo.srt");
  });

  test("opens the translated subtitle folder from the target column context menu", () => {
    const electronMock = installElectronMock();

    render(
      <SegmentsTable
        sourceSegments={[{ id: "1", start: 0, end: 1, text: "A" }]}
        targetSegments={[{ id: "1", start: 0, end: 1, text: "甲" }]}
        onUpdateTarget={() => {}}
        onFileSelect={() => {}}
        sourceSubtitlePath="E:/subs/demo.srt"
        targetSubtitlePath="E:/subs/demo_ZH-CN.srt"
      />,
    );

    fireEvent.contextMenu(screen.getByDisplayValue("甲"));
    fireEvent.click(screen.getByRole("menuitem", { name: "打开译文字幕所在文件夹" }));

    expect(electronMock.showInExplorer).toHaveBeenCalledWith("E:/subs/demo_ZH-CN.srt");
  });
});
