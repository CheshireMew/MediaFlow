import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { EditorPage } from "../pages/EditorPage";
import { TaskProvider } from "../context/TaskProvider";
import { ConfirmationProvider } from "../components/ui/ConfirmationProvider";
import { useEditorStore } from "../stores/editorStore";
import { resetEditorStoreForTests } from "./testFixtures";

const io = vi.hoisted(() => ({ save: vi.fn().mockResolvedValue(false) }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../hooks/editor/useEditorIO", () => ({ useEditorIO: () => ({
  mediaUrl: null, previewPreparation: null, openFile: vi.fn(), openSubtitle: vi.fn(),
  saveSubtitleFile: io.save, loadVideo: vi.fn(), loadSubtitleFromPath: vi.fn(), cancelPreviewPreparation: vi.fn(),
}) }));

beforeEach(() => { resetEditorStoreForTests(); io.save.mockClear(); });

test("opening a video still permits saving a new empty subtitle file", () => {
  useEditorStore.getState().replaceEditorDocument({
    video: { path: "E:/media/source.mp4", name: "source.mp4" }, subtitle: null, previewUrl: null, regions: [],
  });
  render(<ConfirmationProvider><TaskProvider enabled={false}><EditorPage /></TaskProvider></ConfirmationProvider>);
  const save = screen.getByText("header.saveButton").closest("button")!;
  expect(save).toBeEnabled();
  fireEvent.click(save);
  expect(io.save).toHaveBeenCalledWith([]);
});
