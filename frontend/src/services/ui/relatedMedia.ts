import { getMediaExtensionsWithDot } from "../../contracts/openFileContract";
import { fileService } from "../fileService";
import { TRANSLATION_TARGET_LANGUAGES } from "../domain/translationTargetLanguages";

export const RELATED_VIDEO_EXTENSIONS = getMediaExtensionsWithDot("video");

export function stripTranslationLanguageSuffix(pathWithoutExtension: string): string {
  const version = pathWithoutExtension.match(/ \(\d+\)$/)?.[0] ?? "";
  const base = version ? pathWithoutExtension.slice(0, -version.length) : pathWithoutExtension;
  for (const suffix of [...TRANSLATION_TARGET_LANGUAGES.map((language) => language.suffix), "_PR"]) {
    if (base.endsWith(suffix)) {
      return base.slice(0, -suffix.length) + version;
    }
  }
  return pathWithoutExtension;
}

export function buildRelatedVideoCandidatesForSubtitle(subtitlePath: string): string[] {
  const subtitleBasePath = subtitlePath.replace(/\.[^.]+$/, "");
  const basePath = stripTranslationLanguageSuffix(subtitleBasePath);
  const basePathAlreadyIncludesVideoExtension = RELATED_VIDEO_EXTENSIONS.some(
    (extension) => basePath.toLowerCase().endsWith(extension),
  );
  const mediaStemPath = basePathAlreadyIncludesVideoExtension
    ? basePath.replace(/\.[^.]+$/, "")
    : basePath;
  const candidates = RELATED_VIDEO_EXTENSIONS.map(
    (extension) => `${mediaStemPath}${extension}`,
  );
  const unversionedStem = mediaStemPath.replace(/ \(\d+\)$/, "");
  if (unversionedStem !== mediaStemPath) {
    candidates.push(...RELATED_VIDEO_EXTENSIONS.map((extension) => `${unversionedStem}${extension}`));
  }

  const managed = subtitlePath.replaceAll("\\", "/").match(/^(.*)\/\.mediaflow-tasks\/([^/]+)\/[^/]+\/([^/]+)$/);
  const taskCandidates: string[] = [];
  if (managed) {
    const stem = stripTranslationLanguageSuffix(managed[3].replace(/\.[^.]+$/, ""));
    for (const extension of RELATED_VIDEO_EXTENSIONS) {
      taskCandidates.push(`${managed[1]}/.mediaflow-tasks/${managed[2]}/download/${stem}${extension}`);
      taskCandidates.push(`${managed[1]}/${stem}${extension}`);
    }
  }
  const localCandidates = basePathAlreadyIncludesVideoExtension
    ? [basePath, ...candidates.filter((candidate) => candidate !== basePath)]
    : candidates;
  return [...new Set([...localCandidates, ...taskCandidates])];
}

export function formatRelatedVideoCandidateSummary(subtitlePath: string): string {
  const candidates = buildRelatedVideoCandidatesForSubtitle(subtitlePath);
  if (candidates.length === 0) {
    return subtitlePath;
  }

  const [firstCandidate, ...rest] = candidates;
  return `${firstCandidate}${rest.map((candidate) => `/${candidate.replace(/^.*(?=\.[^.]+$)/, "")}`).join("")}`;
}

export async function findRelatedVideoForSubtitle(
  subtitlePath: string,
  sourcePath?: string | null,
): Promise<string | null> {
  const sourceCandidates = sourcePath && RELATED_VIDEO_EXTENSIONS.some((ext) => sourcePath.toLowerCase().endsWith(ext))
    ? [sourcePath] : sourcePath ? buildRelatedVideoCandidatesForSubtitle(sourcePath) : [];
  for (const videoPath of [...sourceCandidates, ...buildRelatedVideoCandidatesForSubtitle(subtitlePath)]) {
    try {
      const size = await fileService.getFileSize(videoPath);
      if (size && size > 0) {
        return videoPath;
      }
    } catch {
      // Ignore missing candidate files.
    }
  }

  return null;
}
