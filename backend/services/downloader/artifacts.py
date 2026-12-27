from __future__ import annotations

from dataclasses import dataclass, field
import mimetypes
from pathlib import Path
from typing import Any, Optional
import re

from loguru import logger

from backend.models.media_contracts import MediaReference, TaskArtifact
from backend.services.media_extensions import MEDIA_EXTENSIONS, media_kind_from_extension
from backend.config import settings
from backend.services.video.media_prober import MediaProber
from backend.utils.owned_process import run_process
from backend.utils.subtitle_parser import SubtitleParser


def sanitize_filename(name: str) -> str:
    if not name:
        return "download"
    # This layer is intentionally narrow: only remove characters that the local
    # filesystem rejects. We do not guess-decode names here because the
    # earlier heuristic re-decoding path caused secondary corruption.
    return re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name)


def infer_media_file_type(path: str) -> str:
    media_kind = media_kind_from_extension(path)
    if media_kind == "audio":
        return "audio"
    return "video"


def resolve_download_streams(path: Path, audio_only: bool) -> tuple[Path, str]:
    if not audio_only and path.suffix.lower() != ".webm":
        return path, infer_media_file_type(str(path))
    info = MediaProber.probe_media(str(path))
    video = any(stream.kind == "video" for stream in info.streams)
    if not info.has_audio:
        if audio_only or not video:
            raise ValueError("Downloaded file contains no audio stream")
        return path, "video"
    if audio_only and (video or (path.suffix.lower() != ".webm" and infer_media_file_type(str(path)) != "audio")):
        # Some sites offer only combined streams. Extract into the task staging area.
        audio = path.with_suffix(".m4a")
        if audio.exists():
            audio = path.with_name(path.stem + ".audio.m4a")
        run_process([settings.FFMPEG_PATH, "-nostdin", "-v", "error", "-n", "-i", str(path),
                     "-map", "0:a:0", "-vn", "-c:a", "aac", "-b:a", "192k", str(audio)],
                    capture_output=True, check=True)
        verified = MediaProber.probe_media(str(audio))
        if not verified.has_audio or any(s.kind == "video" for s in verified.streams):
            raise ValueError("Audio extraction did not produce an audio-only file")
        return audio, "audio"
    return path, "video" if video else "audio"


def infer_media_mime_type(path: str) -> str:
    guessed_type, _ = mimetypes.guess_type(path)
    if guessed_type:
        return guessed_type
    media_type = infer_media_file_type(path)
    if media_type == "audio":
        return "audio/mpeg"
    return "video/mp4"


@dataclass(slots=True)
class DownloadArtifacts:
    media_path: Path
    media_type: str
    subtitle_path: Optional[Path] = None
    warnings: list[str] = field(default_factory=list)
    recovery: list[dict[str, str]] = field(default_factory=list)

    def to_artifacts(self) -> list[TaskArtifact]:
        artifacts = [
            TaskArtifact(
                kind=self.media_type,
                role="output",
                ref=MediaReference(
                    path=str(self.media_path),
                    name=self.media_path.name,
                    type=("audio/webm" if self.media_type == "audio" and self.media_path.suffix.lower() == ".webm"
                          else infer_media_mime_type(str(self.media_path))),
                    media_kind=self.media_type,
                    role="output",
                    origin="task",
                ),
            )
        ]
        if self.subtitle_path:
            artifacts.append(
                TaskArtifact(
                    kind="subtitle",
                    role="output",
                    ref=MediaReference(
                        path=str(self.subtitle_path),
                        name=self.subtitle_path.name,
                        type="application/x-subrip",
                        media_kind="subtitle",
                        role="output",
                        origin="task",
                    ),
                )
            )
        return artifacts


class DownloadArtifactResolver:
    _preferred_media_suffixes = MEDIA_EXTENSIONS
    _subtitle_priority = (
        ".en.vtt",
        ".zh.vtt",
        ".vtt",
        ".en.srt",
        ".zh.srt",
        ".srt",
    )

    def finalize_download(
        self,
        *,
        info: dict[str, Any],
        prepared_path: str,
        subtitle_requested: bool,
        preferred_stem: Optional[str] = None,
        subtitle_error: Optional[str] = None,
        audio_only: bool = False,
    ) -> DownloadArtifacts:
        media_path, recovery = self._resolve_primary_media(Path(prepared_path), info)
        media_path, media_type = resolve_download_streams(media_path, audio_only)
        subtitle_path, warnings = self._resolve_subtitle(media_path, subtitle_requested, subtitle_error)
        media_path, subtitle_path = self._normalize_names(
            media_path,
            subtitle_path,
            preferred_stem=preferred_stem,
        )
        return DownloadArtifacts(
            media_path=media_path,
            media_type=media_type,
            subtitle_path=subtitle_path,
            warnings=warnings,
            recovery=recovery,
        )

    def finalize_existing(
        self,
        *,
        media_path: str | Path,
        preferred_stem: Optional[str] = None,
    ) -> DownloadArtifacts:
        existing_path = Path(media_path)
        normalized_media_path, _ = self._normalize_names(
            existing_path,
            None,
            preferred_stem=preferred_stem,
        )
        return DownloadArtifacts(
            media_path=normalized_media_path,
            media_type=resolve_download_streams(normalized_media_path, False)[1],
        )

    def _resolve_primary_media(
        self,
        prepared_path: Path,
        info: dict[str, Any],
    ) -> tuple[Path, list[dict[str, str]]]:
        recovery: list[dict[str, str]] = []
        # Postprocessing can change the extension or final path. Prefer paths
        # reported by yt-dlp over reconstructing a name from metadata.
        reported_paths = [info.get("filepath"), str(prepared_path), info.get("_filename")]
        reported_paths.extend(item.get("filepath") or item.get("_filename")
                              for item in info.get("requested_downloads") or [])
        for reported in reported_paths:
            if reported:
                candidate = Path(reported)
                if (candidate.is_file() and candidate.stat().st_size > 0
                        and candidate.suffix.lower() in MEDIA_EXTENSIONS
                        and not candidate.stem.startswith(prepared_path.stem + '.f')):
                    if candidate == prepared_path:
                        return candidate, recovery
                    recovery.append({"strategy": "reported_filepath", "path": str(candidate)})
                    return candidate, recovery

        logger.warning(f"File not found at expected path: {prepared_path}. Searching for alternatives...")
        # Names include literal [IDs]. Treating them as glob patterns interprets
        # the brackets as a character class and misses the file that is present.
        candidates = [
            path for path in prepared_path.parent.iterdir()
            if path.is_file() and path.stat().st_size > 0 and path.suffix.lower() in MEDIA_EXTENSIONS
            and not path.stem.startswith(prepared_path.stem + '.f')
        ] if prepared_path.parent.is_dir() else []
        stem_candidates = [path for path in candidates if path.stem == prepared_path.stem]
        if stem_candidates:
            recovered_path = self._sort_media_candidates(stem_candidates)[0]
            recovery.append({"strategy": "matching_stem", "path": str(recovered_path)})
            logger.info(f"Recovered downloaded file by matching stem: {recovered_path}")
            return recovered_path, recovery

        media_id = info.get("id")
        if media_id:
            id_candidates = [path for path in candidates if str(media_id) in path.name]
            if id_candidates:
                recovered_path = self._sort_media_candidates(id_candidates)[0]
                recovery.append(
                    {
                        "strategy": "media_id",
                        "path": str(recovered_path),
                    }
                )
                logger.info(f"Recovered downloaded file by media id: {recovered_path}")
                return recovered_path, recovery

        raise FileNotFoundError(f"File not found: {prepared_path}")

    def _resolve_subtitle(
        self,
        media_path: Path,
        requested: bool,
        subtitle_error: Optional[str],
    ) -> tuple[Optional[Path], list[str]]:
        warnings: list[str] = []
        if not requested:
            return None, warnings

        subtitle_path = self._find_or_convert_subtitle(media_path)
        if subtitle_path:
            return subtitle_path, warnings

        if subtitle_error:
            warnings.append(f"Subtitle download failed: {subtitle_error}")
        else:
            warnings.append("Subtitle download requested, but no subtitle file was produced.")
        return None, warnings

    def _find_or_convert_subtitle(self, media_path: Path) -> Optional[Path]:
        for suffix in self._subtitle_priority:
            candidate = media_path.with_suffix(suffix)
            if not candidate.exists():
                continue

            if candidate.suffix.lower() == ".vtt":
                logger.info(f"Found VTT subtitle: {candidate}")
                srt_out = SubtitleParser.process_vtt_file(candidate)
                if not srt_out or not srt_out.exists():
                    logger.warning(f"Failed to convert subtitle to SRT: {candidate}")
                    continue

                standard_srt_path = media_path.with_suffix(".srt")
                if srt_out != standard_srt_path:
                    try:
                        if standard_srt_path.exists():
                            standard_srt_path.unlink()
                        srt_out.rename(standard_srt_path)
                        srt_out = standard_srt_path
                    except Exception as exc:
                        logger.warning(f"Failed to normalize subtitle filename: {exc}")
                logger.info(f"Selected subtitle: {srt_out}")
                return srt_out

            logger.info(f"Selected subtitle: {candidate}")
            return candidate

        for candidate in sorted(path for path in media_path.parent.iterdir()
                                if path.is_file() and path.suffix.lower() == '.srt'
                                and path.stem.startswith(media_path.stem + '.')):
            logger.info(f"Selected fallback subtitle: {candidate}")
            return candidate

        return None

    def _normalize_names(
        self,
        media_path: Path,
        subtitle_path: Optional[Path],
        *,
        preferred_stem: Optional[str],
    ) -> tuple[Path, Optional[Path]]:
        # Keep the title bytes-as-text we already have and only make it safe for
        # the filesystem. Display/title normalization and filename sanitation must
        # not be conflated; otherwise a front/back encoding issue gets "fixed"
        # twice and ends up with a different wrong filename.
        repaired_stem = sanitize_filename(preferred_stem or media_path.stem) or "download"
        if repaired_stem == media_path.stem:
            return media_path, subtitle_path

        repaired_media_path = media_path.with_name(f"{repaired_stem}{media_path.suffix}")
        if repaired_media_path.exists():
            logger.warning(
                f"Normalized media filename already exists, keeping original path: {repaired_media_path}"
            )
            return media_path, subtitle_path

        logger.info(f"Renaming downloaded media to normalized filename: {repaired_media_path}")
        media_path.rename(repaired_media_path)

        normalized_subtitle_path = subtitle_path
        if subtitle_path and subtitle_path.exists() and subtitle_path.stem == media_path.stem:
            repaired_subtitle_path = subtitle_path.with_name(f"{repaired_stem}{subtitle_path.suffix}")
            if not repaired_subtitle_path.exists():
                subtitle_path.rename(repaired_subtitle_path)
                normalized_subtitle_path = repaired_subtitle_path

        return repaired_media_path, normalized_subtitle_path

    def _sort_media_candidates(self, candidates: list[Path]) -> list[Path]:
        return sorted(
            candidates,
            key=lambda path: (
                path.suffix.lower() in self._preferred_media_suffixes,
                path.stat().st_mtime,
            ),
            reverse=True,
        )
