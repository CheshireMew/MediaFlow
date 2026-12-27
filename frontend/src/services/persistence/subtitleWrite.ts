import { fileService } from "../fileService";
import { toSRT } from "../../utils/subtitleParser";
import type { SubtitleSegment } from "../../types/task";

// A freshly read version alone cannot authorize replacing someone else's edits.
export async function saveDerivedSubtitle(
  path: string, before: SubtitleSegment[] | null, after: SubtitleSegment[],
  current: () => boolean,
) {
  const disk = await fileService.readFileSnapshot(path);
  if (!current()) return "stale";
  const content = toSRT(after);
  if (disk) {
    const existing = disk.content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trimEnd();
    if (existing === content.trimEnd()) return "saved";
    if (!before || existing !== toSRT(before).trimEnd()) return "conflict";
  }
  const result = await fileService.writeFileIfUnchanged(path, content, disk?.version ?? null);
  if (result.status === "error") throw new Error(result.message);
  return result.status;
}
