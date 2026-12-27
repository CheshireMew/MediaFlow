export type OpenFileDialogProfile =
  | "editor-media"
  | "transcriber-media"
  | "editor-subtitle"
  | "translator-subtitle"
  | "executable";

export type OpenFileDialogRequest = {
  defaultPath?: string;
  profile: OpenFileDialogProfile;
};

export type OpenFileDialogResult = {
  path: string;
  name: string;
  size: number;
  file_version?: string;
} | null;

export type MediaKind = "audio" | "video" | "image";

export const MEDIA_EXTENSIONS = {
  video: ["mp4", "mkv", "avi", "mov", "wmv", "flv", "webm", "m4v", "ts", "mts"],
  audio: ["mp3", "wav", "flac", "aac", "ogg", "m4a", "wma", "opus"],
  image: ["jpg", "jpeg", "png", "webp", "bmp", "gif", "tiff", "tif"],
} as const satisfies Record<MediaKind, readonly string[]>;

export const EDITOR_SUBTITLES = ["srt"] as const;
export const TRANSLATOR_SUBTITLES = ["srt", "vtt", "ass", "ssa"] as const;

type OpenFileProfileDefinition = {
  label: Record<"en" | "zh" | "ja", string>;
  mediaKinds: readonly MediaKind[];
  extensions: readonly string[];
};

const OPEN_FILE_PROFILE_DEFINITIONS: Record<
  OpenFileDialogProfile,
  OpenFileProfileDefinition
> = {
  "editor-media": {
    label: { en: "Editor Media Files", zh: "编辑器媒体文件", ja: "編集用メディアファイル" },
    mediaKinds: ["audio", "video"],
    extensions: [],
  },
  "transcriber-media": {
    label: { en: "Audio and Video Files", zh: "音频和视频文件", ja: "音声と動画ファイル" },
    mediaKinds: ["audio", "video"],
    extensions: [],
  },
  "editor-subtitle": {
    label: { en: "Subtitle Files", zh: "字幕文件", ja: "字幕ファイル" },
    mediaKinds: [],
    extensions: EDITOR_SUBTITLES,
  },
  "translator-subtitle": {
    label: { en: "Subtitle Files", zh: "字幕文件", ja: "字幕ファイル" },
    mediaKinds: [],
    extensions: TRANSLATOR_SUBTITLES,
  },
  executable: {
    label: { en: "Executable Files", zh: "可执行文件", ja: "実行ファイル" },
    mediaKinds: [],
    extensions: ["exe"],
  },
};

function getProfileKinds(profile: OpenFileDialogProfile) {
  return OPEN_FILE_PROFILE_DEFINITIONS[profile].mediaKinds;
}

function getProfileExtensions(profile: OpenFileDialogProfile): string[] {
  const definition = OPEN_FILE_PROFILE_DEFINITIONS[profile];
  return [
    ...definition.mediaKinds.flatMap((kind) => getMediaExtensions(kind)),
    ...definition.extensions,
  ];
}

export function getMediaExtensions(kind: MediaKind): string[] {
  return [...MEDIA_EXTENSIONS[kind]];
}

export function getMediaExtensionsWithDot(kind: MediaKind): string[] {
  return getMediaExtensions(kind).map((extension) => `.${extension}`);
}

function getNormalizedExtension(fileName: string) {
  const extension = fileName.split(".").pop()?.toLowerCase();
  return extension && fileName.includes(".") ? extension : "";
}

export function buildOpenFileDialogFilters(profile: OpenFileDialogProfile, locale: "zh" | "en" | "ja" = "en") {
  const allFiles = { en: "All Files", zh: "所有文件", ja: "すべてのファイル" };
  return [
    {
      name: OPEN_FILE_PROFILE_DEFINITIONS[profile].label[locale],
      extensions: getProfileExtensions(profile),
    },
    ...profile.endsWith("-subtitle") ? [] : [{ name: allFiles[locale], extensions: ["*"] }],
  ];
}

export function buildHtmlFileAccept(profile: OpenFileDialogProfile) {
  return getProfileExtensions(profile)
    .map((extension) => `.${extension}`)
    .join(",");
}

export function fileMatchesOpenDialogProfile(
  file: { name?: string; path?: string; type?: string | null },
  profile: OpenFileDialogProfile,
) {
  const allowedKinds = getProfileKinds(profile);
  const fileType = (file.type ?? "").toLowerCase();

  if (fileType.startsWith("audio/")) {
    return allowedKinds.includes("audio");
  }

  if (fileType.startsWith("video/")) {
    return allowedKinds.includes("video");
  }

  if (fileType.startsWith("image/")) {
    return allowedKinds.includes("image");
  }

  const fileName = file.name ?? file.path ?? "";
  const extension = getNormalizedExtension(fileName);
  if (!extension) {
    return false;
  }

  return getProfileExtensions(profile).includes(extension);
}
