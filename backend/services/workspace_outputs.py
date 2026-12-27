"""Readable output names, reserved per task before files become visible."""
import hashlib
import json
import os
from pathlib import Path
import shutil

from backend.config import settings
from backend.services.task_paths import download_receipt_path
from backend.core.owned_work import check_work_control
from backend.utils.atomic_files import staging_path, write_json_atomic
from backend.services.download_staging import download_work_dir as download_work_dir, maintain_staging, pin_staging
from backend.services.task_assets import media_version
from backend.services.task_publication import published_files, record_publication
from backend.models.application_errors import ConflictError

from backend.services.task_file_index import (
    file_index, output_lock as _output_lock, remember_private, share_outputs,
    readable_name as readable_name, reserve_output,
)


def check_export_target(target: str, inputs=()) -> None:
    destination = Path(target).resolve()
    with file_index() as db:
        protected = {Path(path).resolve() for path in inputs if path}
        if destination in protected or db.execute("SELECT 1 FROM names WHERE normalized=?",
                                                  (str(destination).casefold(),)).fetchone():
            raise ConflictError("Export would replace a source or reserved task file. Choose a different name.",
                                code="task_output_conflict", details={"path": str(destination)})


def verify_overwrite(target: str, expected: str) -> None:
    try:
        if expected and Path(target).is_file() and media_version(target) == expected:
            return
    except OSError:
        pass
    raise ConflictError("Export destination changed since confirmation. Choose the destination again.",
                        code="task_output_conflict", details={"path": target})


def publish_export_alias(source: str, target: str, inputs, *, expected_version: str, task_id: str | None = None) -> None:
    # The long copy and flush never hold the shared name reservation lock.
    verify_overwrite(target, expected_version)
    staged = staging_path(target)
    try:
        with open(source, "rb") as src, staged.open("xb") as dest:
            while block := src.read(1024 * 1024):
                check_work_control()
                dest.write(block)
            dest.flush()
            os.fsync(dest.fileno())
        record_publication(task_id, "alias", [(staged, Path(target))])
        with _output_lock:
            check_export_target(target, inputs)
            check_work_control()
            verify_overwrite(target, expected_version)
            os.replace(staged, target)
    finally:
        staged.unlink(missing_ok=True)


def render_video(render, target: str, task_id: str | None, inputs, overwrite_version: str | None):
    """Render privately. A new file never replaces an existing directory entry."""
    if existing := published_files(task_id, "synthesize"):
        if overwrite_version and not published_files(task_id, "alias"):
            publish_export_alias(str(existing[0]), target, inputs, expected_version=overwrite_version, task_id=task_id)
        return str(existing[0])
    if overwrite_version:
        check_export_target(target, inputs)
        verify_overwrite(target, overwrite_version)
    destination = reserve_output(Path(target), task_id, "synthesize", numbered=bool(overwrite_version))
    stage = staging_path(destination)
    try:
        render(str(stage))
        if not stage.is_file() or not stage.stat().st_size:
            raise RuntimeError("Synthesis did not produce a video")
        check_work_control()
        record_publication(task_id, "synthesize", [(stage, destination)])
        try:
            if os.name == "nt":
                os.rename(stage, destination)
            else:
                os.link(stage, destination)
        except FileExistsError as exc:
            raise ConflictError("Reserved output was occupied during rendering", code="task_output_conflict") from exc
    finally:
        stage.unlink(missing_ok=True)
    if overwrite_version:
        publish_export_alias(str(destination), target, inputs, expected_version=overwrite_version, task_id=task_id)
    return str(destination)


def _download_digest(path: Path) -> str:
    # Retry can happen long after a rename. Same-length replacements must not pass.
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            check_work_control()
            digest.update(chunk)
    return digest.hexdigest()


def publish_download(result, task_id: str | None):
    """Journal final names before moving files so an interrupted move can resume."""
    from backend.services.media_extensions import MEDIA_EXTENSIONS
    media = next((a for a in result.artifacts if a.kind in {'video', 'audio'}), None)
    if media is None:
        raise RuntimeError('Download returned no media file')
    source = Path(media.ref.path)
    if not source.is_file() or source.stat().st_size <= 0 or source.suffix.lower() not in MEDIA_EXTENSIONS:
        raise RuntimeError(f'Downloaded media is missing, empty or incomplete: {source}')
    target = reserve_output(settings.WORKSPACE_DIR / source.name, task_id, 'download')
    moves = []
    for artifact in result.artifacts:
        original = Path(artifact.ref.path)
        if not original.is_file() or original.stat().st_size <= 0:
            raise RuntimeError(f'Downloaded output is missing or empty: {original}')
        destination = target if artifact is media else reserve_output(
            target.with_suffix(original.suffix), task_id, 'download-subtitle')
        size = original.stat().st_size
        moves.append({'source': str(original), 'target': str(destination), 'size': size,
                      'sha256': _download_digest(original) if task_id else None})
        artifact.ref = artifact.ref.model_copy(update={
            'path': str(destination), 'name': destination.name, 'size': size,
            'source_path': str(target) if artifact is not media else artifact.ref.source_path,
        })
    if result.outputs.download:
        result.outputs.download.filename = target.name
    if task_id:
        write_json_atomic(download_receipt_path(task_id), {'result': result.model_dump(mode='json'), 'moves': moves})
        remember_private(task_id, download_receipt_path(task_id))
    _finish_moves(moves)
    maintain_staging(published=moves)
    for item in result.artifacts:
        item.ref = item.ref.model_copy(update={"file_version": media_version(item.ref.path)})
    return result


def _finish_moves(moves, *, recovering=False):
    for move in moves:
        check_work_control()
        source, target = Path(move['source']), Path(move['target'])
        if recovering:
            path = target if target.is_file() else source
            if (not move.get('sha256') or not path.is_file() or path.stat().st_size != move['size']
                    or _download_digest(path) != move['sha256']):
                raise ConflictError("Cannot verify the previous download. Start a new download.",
                                    code="download_changed")
        if source.resolve() != target.resolve() and source.is_file() and not (recovering and target.exists()):
            if source.stat().st_size != move['size']:
                raise RuntimeError(f'Downloaded output changed: {source}')
            if target.exists():
                raise FileExistsError(f'Output already exists: {target}')
            target.parent.mkdir(parents=True, exist_ok=True)
            try:
                os.rename(source, target)
            except OSError as exc:
                if exc.errno != 18 and getattr(exc, 'winerror', None) != 17:
                    raise
                shutil.move(str(source), str(target))
        if not target.is_file() or target.stat().st_size != move['size'] or move['size'] <= 0:
            raise RuntimeError(f'Previously downloaded file changed or is missing: {target}')


def completed_download(task_id: str | None):
    if not task_id or not download_receipt_path(task_id).is_file():
        return None
    from backend.models.media_contracts import TaskResult
    receipt = json.loads(download_receipt_path(task_id).read_text('utf-8'))
    _finish_moves(receipt['moves'], recovering=True)
    maintain_staging(published=receipt['moves'])
    result = TaskResult.model_validate(receipt['result'])
    for artifact in result.artifacts:
        path = Path(artifact.ref.path)
        if not path.is_file() or path.stat().st_size != artifact.ref.size:
            raise RuntimeError(f'Previously downloaded file changed or is missing: {path}')
        artifact.ref = artifact.ref.model_copy(update={"file_version": media_version(path)})
    return result


def retry_download_receipt(previous_id: str) -> dict | None:
    path = download_receipt_path(previous_id)
    if not path.is_file():
        return None
    receipt = json.loads(path.read_text("utf-8"))
    if not receipt.get("moves") or any(not move.get("sha256") for move in receipt["moves"]):
        raise ConflictError("Previous download has no content record. Start a new download.",
                            code="download_unverified")
    return receipt


def inherit_download(task_id: str, receipt: dict) -> None:
    # Publish before queueing so a restart can resume even after the old task is trimmed.
    write_json_atomic(download_receipt_path(task_id), receipt)
    remember_private(task_id, download_receipt_path(task_id))
    pin_staging(task_id, receipt["moves"])
    share_outputs(task_id, (move["target"] for move in receipt["moves"]))
