import type { ElectronFile } from "../../types/electron";
import type { MediaReference as GeneratedMediaReference } from "../../types/generatedApi";
import { getMediaExtensionsWithDot } from "../../contracts/openFileContract";

export type MediaReference = GeneratedMediaReference;

const VIDEO_EXTENSIONS = new Set(getMediaExtensionsWithDot("video"));
const AUDIO_EXTENSIONS = new Set(getMediaExtensionsWithDot("audio"));

type MediaReferenceDefaults = {
  name?: string | null;
  size?: number | null;
  file_version?: string | null;
  type?: string | null;
  media_id?: string;
  media_kind?: string | null;
  role?: string | null;
  origin?: string | null;
  source_path?: string | null;
};

function getBasenameFromPath(filePath: string, defaultName?: string) {
  const normalized = typeof filePath === "string" ? filePath.trim() : "";
  if (!normalized) {
    return defaultName ?? "";
  }

  const segments = normalized.split(/[\\/]/);
  const basename = segments[segments.length - 1];
  return basename || defaultName || normalized;
}

function isMediaReferenceCandidate(
  value: unknown,
): value is Partial<MediaReference> & { path: string } {
  return Boolean(
    value &&
      typeof value === "object" &&
      "path" in value &&
      typeof (value as { path?: unknown }).path === "string",
  );
}

function createMediaReference(params: {
  path: string;
  name?: string | null;
  size?: number | null;
  file_version?: string | null;
  type?: string | null;
  media_id?: string;
  media_kind?: string | null;
  role?: string | null;
  origin?: string | null;
  source_path?: string | null;
}): MediaReference {
  const { path, name, size, type, media_id, media_kind, role, origin, source_path } = params;
  const reference: MediaReference = {
    path,
    name: name?.trim() || getBasenameFromPath(path, "media"),
  };
  if (params.file_version) reference.file_version = params.file_version;
  if (size !== undefined) reference.size = size;
  if (type !== undefined) reference.type = type;
  if (media_id !== undefined) reference.media_id = media_id;
  if (media_kind !== undefined) reference.media_kind = media_kind;
  if (role !== undefined) reference.role = role;
  if (origin !== undefined) reference.origin = origin;
  if (source_path !== undefined) reference.source_path = source_path;
  return reference;
}

export function normalizeMediaReference(
  value: unknown,
  defaults: MediaReferenceDefaults = {},
): MediaReference | null {
  if (!isMediaReferenceCandidate(value)) {
    return null;
  }

  const path = value.path.trim();
  if (!path) {
    return null;
  }

  return createMediaReference({
    path,
    name: typeof value.name === "string" ? value.name : defaults.name,
    file_version: typeof value.file_version === "string" ? value.file_version : defaults.file_version,
    size: typeof value.size === "number" ? value.size : defaults.size,
    type: typeof value.type === "string" ? value.type : defaults.type,
    media_id: typeof value.media_id === "string" ? value.media_id : defaults.media_id,
    media_kind: typeof value.media_kind === "string" ? value.media_kind : defaults.media_kind,
    role: typeof value.role === "string" ? value.role : defaults.role,
    origin: typeof value.origin === "string" ? value.origin : defaults.origin,
    source_path: typeof value.source_path === "string" ? value.source_path : defaults.source_path,
  });
}

export function mediaReferenceFromPath(
  pathValue: string,
  defaults: MediaReferenceDefaults = {},
): MediaReference | null {
  const path = pathValue.trim();
  if (!path) {
    return null;
  }
  return createMediaReference({ path, ...defaults });
}

export function mediaReferenceFromElectronFile(
  file: ElectronFile | null | undefined,
): MediaReference | null {
  if (!file?.path) {
    return null;
  }

  return createMediaReference({
    path: file.path,
    name: file.name,
    file_version: file.file_version,
    size: typeof file.size === "number" ? file.size : undefined,
    type: file.type,
    origin: "file-selection",
  });
}

export function toElectronFile(reference: MediaReference): ElectronFile {
  const kind = resolveMediaReferenceKind(reference);
  const extension = reference.path.split('.').pop()?.toLowerCase() ?? '';
  const audioTypes: Record<string, string> = {
    mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', aac: 'audio/aac',
    ogg: 'audio/ogg', m4a: 'audio/mp4', wma: 'audio/x-ms-wma', opus: 'audio/opus',
  };
  const type = reference.type && (!kind || reference.type.startsWith(`${kind}/`))
    ? reference.type
    : kind === 'audio' ? audioTypes[extension] ?? 'audio/octet-stream'
      : kind === 'video' ? 'video/mp4' : '';
  return {
    name: reference.name,
    path: reference.path,
    size: reference.size ?? 0,
    ...(reference.file_version && { file_version: reference.file_version }),
    type,
  } as ElectronFile;
}

export function mediaPathKey(path: string) {
  const value = path.replaceAll("\\", "/");
  return /^[a-z]:\//i.test(value) || value.startsWith("//") ? value.toLowerCase() : value;
}

export function sameMediaPath(a?: string | null, b?: string | null) {
  return !!a && !!b && mediaPathKey(a) === mediaPathKey(b);
}

export function matchesRecordedMedia(
  current: MediaReference | null,
  recorded: MediaReference | null,
  recordedAtMs?: number,
) {
  if (!current || !recorded || !sameMediaPath(current.path, recorded.path)) return false;
  if (recorded.file_version) return current.file_version === recorded.file_version;
  if (!current.file_version) return !current.size || !recorded.size || current.size === recorded.size;

  // Older snapshots recorded the size only. For task history the file must
  // also predate submission. Never apply this fallback to a version mismatch.
  if (!recorded.size || current.size !== recorded.size) return false;
  if (recordedAtMs === undefined) return true;
  const match = /^(\d+):(\d+)$/.exec(current.file_version);
  return !!match && Number(match[1]) === recorded.size && Number.isSafeInteger(recordedAtMs)
    && BigInt(match[2]) / 1_000_000n <= BigInt(recordedAtMs);
}

export function resolveMediaReferencePath(
  reference?: Pick<MediaReference, "path"> | null,
) {
  return reference?.path ?? null;
}

export function resolveMediaReferenceKind(
  reference?: Pick<MediaReference, "media_kind" | "type" | "path"> | null,
): "video" | "audio" | null {
  if (!reference) return null;

  const explicitKind = reference.media_kind?.trim().toLowerCase();
  if (explicitKind === "video" || explicitKind === "audio") {
    return explicitKind;
  }

  const lowerPath = reference.path.toLowerCase();
  if (lowerPath.endsWith(".webm") && reference.type?.toLowerCase() === "audio/webm") return "audio";
  if ([...VIDEO_EXTENSIONS].some((extension) => lowerPath.endsWith(extension))) {
    return "video";
  }
  if ([...AUDIO_EXTENSIONS].some((extension) => lowerPath.endsWith(extension))) {
    return "audio";
  }
  const mimeType = reference.type?.trim().toLowerCase();
  if (mimeType?.startsWith("video/")) return "video";
  if (mimeType?.startsWith("audio/")) return "audio";
  return null;
}

export function isVideoMediaReference(
  reference?: Pick<MediaReference, "media_kind" | "type" | "path"> | null,
) {
  return resolveMediaReferenceKind(reference) === "video";
}
