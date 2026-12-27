import { describe, expect, it } from "vitest";
import {
  buildHtmlFileAccept,
  buildOpenFileDialogFilters,
  fileMatchesOpenDialogProfile,
  getMediaExtensionsWithDot,
} from "../contracts/openFileContract";

describe("openFileContract", () => {
  it("keeps image extensions out of the transcriber picker", () => {
    const filters = buildOpenFileDialogFilters("transcriber-media");
    expect(filters[0].extensions).toContain("mp4");
    expect(filters[0].extensions).toContain("ts");
    expect(filters[0].extensions).toContain("mp3");
    expect(filters[0].extensions).not.toContain("jpg");
    expect(filters[0].extensions).not.toContain("png");
    expect(buildHtmlFileAccept("transcriber-media")).not.toContain(".jpg");
  });

  it("shows only formats accepted by each subtitle importer", () => {
    expect(buildHtmlFileAccept("editor-subtitle")).toBe(".srt");
    expect(buildHtmlFileAccept("translator-subtitle")).toBe(".srt,.vtt,.ass,.ssa");
    expect(buildOpenFileDialogFilters("editor-subtitle")).toEqual([{ name: "Subtitle Files", extensions: ["srt"] }]);
    expect(fileMatchesOpenDialogProfile({ name: "captions.ass" }, "translator-subtitle")).toBe(true);
    expect(fileMatchesOpenDialogProfile({ name: "captions.ass" }, "editor-subtitle")).toBe(false);
    expect(fileMatchesOpenDialogProfile({ name: "captions.txt" }, "translator-subtitle")).toBe(false);
  });

  it("localizes native dialog filters and keeps their extension sets unchanged", () => {
    expect(buildOpenFileDialogFilters("editor-subtitle", "zh")).toEqual([{ name: "字幕文件", extensions: ["srt"] }]);
    expect(buildOpenFileDialogFilters("executable", "ja").map(filter => filter.name)).toEqual(["実行ファイル", "すべてのファイル"]);
  });

  it("matches dragged files against the same profile contract", () => {
    expect(
      fileMatchesOpenDialogProfile(
        { name: "podcast.mp3", type: "audio/mpeg" },
        "transcriber-media",
      ),
    ).toBe(true);
    expect(
      fileMatchesOpenDialogProfile(
        { name: "cover.jpg", type: "image/jpeg" },
        "transcriber-media",
      ),
    ).toBe(false);
    expect(
      fileMatchesOpenDialogProfile(
        { name: "sample.mkv", type: "" },
        "transcriber-media",
      ),
    ).toBe(true);
    expect(
      fileMatchesOpenDialogProfile(
        { name: "capture.ts", type: "" },
        "editor-media",
      ),
    ).toBe(true);
  });

  it("exposes dotted video extensions for sibling media lookups", () => {
    expect(getMediaExtensionsWithDot("video")).toEqual(
      expect.arrayContaining([".mp4", ".ts", ".mts"]),
    );
  });
});
