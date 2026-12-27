/* @vitest-environment jsdom */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { EditorHeader } from "../components/editor/EditorHeader";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

function renderHeader(overrides: Partial<React.ComponentProps<typeof EditorHeader>> = {}) {
  const props: React.ComponentProps<typeof EditorHeader> = {
    mode: "subtitles", canSave: false, canTranslate: false, canExport: false,
    isExporting: false, selectedCount: 0,
    onModeChange: vi.fn(), onOpenFile: vi.fn(), onOpenSubtitle: vi.fn(),
    onSave: vi.fn(), onSaveAs: vi.fn(), onTranslate: vi.fn(),
    onExport: vi.fn(), onConfigureExport: vi.fn(), onQuickExport: vi.fn(),
    ...overrides,
  };
  render(<EditorHeader {...props} />);
  return props;
}

const button = (name: string) => screen.getByRole("button", { name });
describe("EditorHeader export entry", () => {
  it("keeps both open actions in the header and disables actions without inputs", () => {
    const props = renderHeader();
    fireEvent.click(button("header.clipMode"));
    expect(props.onModeChange).toHaveBeenCalledWith("clips");
    fireEvent.click(button("header.openMenu"));
    expect(screen.getByTitle("header.openFileTooltip")).toBeEnabled();
    fireEvent.click(screen.getByTitle("header.openSubtitleTooltip"));
    expect(props.onOpenSubtitle).toHaveBeenCalledOnce();
    expect(button("header.saveButton")).toBeDisabled();
    expect(button("header.saveButton")).toHaveAttribute("title", "header.saveRequiresVideoTooltip");
    fireEvent.click(button("moreActions"));
    expect(screen.getByText("header.saveAsTooltip").closest("button")).toBeDisabled();
    expect(screen.getByTitle("header.translateRequiresSubtitlesTooltip")).toBeDisabled();
  });

  it("keeps save as and translation available with subtitles", () => {
    const props = renderHeader({ canSave: true, canTranslate: true });
    fireEvent.click(button("header.saveButton"));
    fireEvent.click(button("moreActions"));
    fireEvent.click(screen.getByText("header.saveAsTooltip"));
    fireEvent.click(button("moreActions"));
    fireEvent.click(screen.getByTitle("header.translateTooltip"));
    expect(props.onSave).toHaveBeenCalledOnce();
    expect(props.onSaveAs).toHaveBeenCalledOnce();
    expect(props.onTranslate).toHaveBeenCalledOnce();
  });

  it("keeps only clip export in clip mode and offers quick export via the arrow", () => {
    const props = renderHeader({ mode: "clips", selectedCount: 1 });
    expect(screen.queryByText("header.exportButton")).toBeNull();
    fireEvent.click(button("clips.configureExportButton"));
    fireEvent.click(button("clips.quickExportButton"));
    fireEvent.click(screen.getByRole("menuitem", { name: "clips.quickExportButton" }));
    expect(props.onConfigureExport).toHaveBeenCalledOnce();
    expect(props.onQuickExport).toHaveBeenCalledOnce();
  });

  it.each([{ selectedCount: 0 }, { selectedCount: 2, isExporting: true }])("disables both clip actions when unavailable %o", options => {
    renderHeader({ mode: "clips", ...options });
    expect(button("clips.configureExportButton")).toBeDisabled();
    expect(button("clips.quickExportButton")).toBeDisabled();
  });

  it("does not open an empty export panel without a video", () => {
    const { onExport } = renderHeader();
    const exportButton = screen.getByText("header.exportButton").closest("button");

    expect(exportButton).toBeDisabled();
    expect(exportButton).toHaveAttribute("title", "header.exportRequiresVideoTooltip");
    if (exportButton) fireEvent.click(exportButton);
    expect(onExport).not.toHaveBeenCalled();
  });

  it("enables video export when a source is loaded", () => {
    const { onExport } = renderHeader({ canExport: true });
    const exportButton = screen.getByText("header.exportButton").closest("button");

    expect(exportButton).toBeEnabled();
    if (exportButton) fireEvent.click(exportButton);
    expect(onExport).toHaveBeenCalledOnce();
  });
});
