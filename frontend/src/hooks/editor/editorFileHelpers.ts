import { parseSRT, toSRT } from "../../utils/subtitleParser";
import type { SubtitleSegment } from "../../types/task";
import { fileService } from "../../services/fileService";
import { TRANSLATION_TARGET_LANGUAGES } from "../../services/domain";
import { logicalOutputPath } from "../../services/ui/generatedOutputPath";

import { EDITOR_SUBTITLES } from "../../contracts/openFileContract";
export const SUPPORTED_EDITOR_SUBTITLE_EXTENSIONS = EDITOR_SUBTITLES.map(ext => "." + ext);

export function isSupportedEditorSubtitlePath(path: string): boolean {
  const normalized = path.toLowerCase();
  return SUPPORTED_EDITOR_SUBTITLE_EXTENSIONS.some((ext) =>
    normalized.endsWith(ext),
  );
}

/** Convert a local file path to a file:// URL, encoding all special characters including # */
export function pathToFileURL(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  return `file:///${encodeURI(normalized).replace(/#/g, "%23")}`;
}

export async function loadEditorSubtitle(path: string) {
  const snapshot = await fileService.readFileSnapshot(path);
  return { regions: snapshot ? parseSRT(snapshot.content) : [], subtitleVersion: snapshot?.version ?? null };
}

export function buildRelatedSubtitleCandidates(videoPath: string): string[] {
  const priorities = [
    ...TRANSLATION_TARGET_LANGUAGES.map(({ suffix }) => suffix),
    "",
  ];
  const paths = [videoPath];
  const managed = videoPath.match(/^(.*[\\/]\.mediaflow-tasks[\\/][^\\/]+[\\/])[^\\/]+[\\/]([^\\/]+)$/);
  if (managed) {
    paths.unshift(`${managed[1]}translate/${managed[2]}`, `${managed[1]}transcribe/${managed[2]}`);
    paths.push(logicalOutputPath(videoPath));
  }
  const bases = [...new Set(paths.map((path) => path.replace(/\.[^.]+$/, "")))];
  return priorities.flatMap((suffix) => bases.map((base) => `${base}${suffix}.srt`));
}

export function editorSubtitleInput(enabled: boolean, subtitle: import("../../services/ui/mediaReference").MediaReference | null,
  regions: SubtitleSegment[]) {
  return enabled
    ? { srt_ref: subtitle, subtitle_snapshot: serializeEditorSubtitles(regions) }
    : { srt_ref: null };
}

export function serializeEditorSubtitles(regions: SubtitleSegment[]): string {
  return toSRT(regions);
}
