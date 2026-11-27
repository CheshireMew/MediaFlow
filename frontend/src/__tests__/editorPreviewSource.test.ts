import { afterEach, describe, expect, it, vi } from "vitest";
import {
  resolveEditorPreviewMediaUrl,
} from "../hooks/editor/editorPreviewSource";
import { editorService } from "../services/domain";
import { installElectronMock } from "./testUtils/electronMock";

describe("editorPreviewSource", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("asks the backend to verify codecs even when the input has an mp4 extension", async () => {
    installElectronMock();
    const previewSpy = vi.spyOn(editorService, "resolvePreviewMediaSource").mockResolvedValue({
      source_ref: { path: "E:/media/source.mp4", name: "source.mp4" },
      media_ref: { path: "E:/media/source.mp4", name: "source.mp4" }, remuxed: false,
    });

    await expect(resolveEditorPreviewMediaUrl({ path: "E:/media/source.mp4", name: "source.mp4" })).resolves.toContain(
      "source.mp4",
    );
    expect(previewSpy).toHaveBeenCalledWith({ video_ref: { path: "E:/media/source.mp4", name: "source.mp4" } }, undefined);
  });

  it("uses backend remuxed preview media for transport streams", async () => {
    installElectronMock();
    vi.spyOn(editorService, "resolvePreviewMediaSource").mockResolvedValue({
      source_ref: { path: "E:/media/source.ts", name: "source.ts" },
      media_ref: { path: "E:/cache/source-preview.mp4", name: "source-preview.mp4" },
      remuxed: true,
    });

    await expect(resolveEditorPreviewMediaUrl({ path: "E:/media/source.ts", name: "source.ts" })).resolves.toContain(
      "source-preview.mp4",
    );
  });

  it("propagates a preview conversion failure so an incompatible source is not opened", async () => {
    installElectronMock();
    vi.spyOn(editorService, "resolvePreviewMediaSource").mockRejectedValue(new Error("conversion failed"));
    await expect(resolveEditorPreviewMediaUrl({ path: "E:/media/source.mp4", name: "source.mp4" }))
      .rejects.toThrow("conversion failed");
  });
});
