"""Readable output names, reserved per task before files become visible."""
import hashlib
import json
import os
from pathlib import Path
import re
import threading
import shutil
import uuid

from backend.config import settings
from backend.core.owned_work import check_work_control
from backend.utils.atomic_files import write_json_atomic

_output_lock = threading.RLock()


def readable_name(name: str) -> str:
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_', name).strip().rstrip(' .')
    name = re.sub(r' \[[0-9a-f]{12,32}\]', '', name)
    path = Path(name or 'download')
    stem = path.stem.rstrip(' .') or 'download'
    if re.fullmatch(r'(?i:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])', stem):
        stem = '_' + stem
    suffix = re.search(r'(_(?:ZH-CN|ZH-TW|EN|JP|ES|FR|DE|RU|PR))$', stem)
    ending = suffix.group(0) if suffix else ''
    stem = stem[:-len(ending)] if ending else stem
    return stem[:130].rstrip(' .') + ending + path.suffix


def reserve_output(target: Path, task_id: str | None, step: str, *, numbered=False) -> Path:
    target = Path(target).resolve()
    target = target.with_name(readable_name(target.name))
    target.parent.mkdir(parents=True, exist_ok=True)
    manifest = settings.USER_DATA_DIR / 'output-paths.json'
    key = hashlib.sha256(f'{task_id}|{step}|{target}'.encode()).hexdigest() if task_id else uuid.uuid4().hex
    with _output_lock:
        records = json.loads(manifest.read_text('utf-8')) if manifest.exists() else {}
        if key in records:
            return Path(records[key])
        reserved = {str(value).casefold() for value in records.values()}
        candidate = target
        number = 1 if numbered else 0
        while True:
            if number:
                candidate = target.with_name(f'{target.stem} ({number}){target.suffix}')
            if not candidate.exists() and str(candidate).casefold() not in reserved:
                break
            number += 1
        records[key] = str(candidate)
        write_json_atomic(manifest, records)
        return candidate


def download_work_dir(task_id: str | None) -> Path:
    identity = hashlib.sha256(task_id.encode()).hexdigest()[:24] if task_id else uuid.uuid4().hex
    directory = settings.TEMP_DIR / 'downloads' / identity
    directory.mkdir(parents=True, exist_ok=True)
    return directory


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
        moves.append({'source': str(original), 'target': str(destination), 'size': size})
        artifact.ref = artifact.ref.model_copy(update={
            'path': str(destination), 'name': destination.name, 'size': size,
            'source_path': str(target) if artifact is not media else artifact.ref.source_path,
        })
    if result.outputs.download:
        result.outputs.download.filename = target.name
    if task_id:
        write_json_atomic(_download_receipt(task_id), {'result': result.model_dump(mode='json'), 'moves': moves})
    _finish_moves(moves)
    return result


def _finish_moves(moves):
    for move in moves:
        check_work_control()
        source, target = Path(move['source']), Path(move['target'])
        if source.resolve() != target.resolve() and source.is_file():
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


def _download_receipt(task_id: str) -> Path:
    return settings.USER_DATA_DIR / 'download-results' / (hashlib.sha256(task_id.encode()).hexdigest() + '.json')


def completed_download(task_id: str | None):
    if not task_id or not _download_receipt(task_id).is_file():
        return None
    from backend.models.media_contracts import TaskResult
    receipt = json.loads(_download_receipt(task_id).read_text('utf-8'))
    _finish_moves(receipt['moves'])
    result = TaskResult.model_validate(receipt['result'])
    for artifact in result.artifacts:
        path = Path(artifact.ref.path)
        if not path.is_file() or path.stat().st_size != artifact.ref.size:
            raise RuntimeError(f'Previously downloaded file changed or is missing: {path}')
    return result
