import { describe, expect, it, vi } from "vitest";
import { buildRelatedVideoCandidatesForSubtitle, findRelatedVideoForSubtitle } from "../services/ui/relatedMedia";
import { fileService } from "../services/fileService";

vi.mock("../services/fileService", () => ({ fileService: { getFileSize: vi.fn() } }));

describe("flat workspace subtitle association", () => {
  it("recognizes language and numbered subtitle versions", () => {
    const paths = buildRelatedVideoCandidatesForSubtitle("E:/workspace/演示_ZH-CN (1).srt");
    expect(paths).toContain("E:/workspace/演示 (1).mp4");
    expect(paths).toContain("E:/workspace/演示.mp4");
    expect(paths.some((path) => path.includes("_ZH-CN"))).toBe(false);
  });

  it("uses the recorded source before guessing from a subtitle name", async () => {
    vi.mocked(fileService.getFileSize).mockResolvedValue(100);
    expect(await findRelatedVideoForSubtitle("E:/workspace/演示 (2).srt", "E:/workspace/演示.mp4"))
      .toBe("E:/workspace/演示.mp4");
  });
});
