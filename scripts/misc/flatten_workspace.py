"""Flatten existing outputs and rewrite persisted references while MediaFlow is stopped.

Dry run: python -m scripts.misc.flatten_workspace
Apply:   python -m scripts.misc.flatten_workspace --apply
Resume:  python -m scripts.misc.flatten_workspace --resume <journal.json>
"""
import argparse
from datetime import datetime
import hashlib
import json
from pathlib import Path
import re
import shutil
import sqlite3
from urllib.parse import quote

from backend.config import settings
from backend.services.media_extensions import MEDIA_EXTENSIONS, SUBTITLE_EXTENSIONS
from backend.services.workspace_outputs import readable_name
from backend.utils.atomic_files import write_json_atomic


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def plan_files(workspace, archive, staging, extras=()):
    files = sorted({*(p for p in workspace.rglob('*') if p.is_file()
                    and p.suffix.lower() in MEDIA_EXTENSIONS | SUBTITLE_EXTENSIONS), *extras},
                   key=lambda p: (len(p.parts), str(p).casefold()))
    occupied, mapping, moves = {}, {}, []
    for source in files:
        target = workspace / readable_name(source.name)
        number = 0
        while str(target).casefold() in occupied:
            previous = occupied[str(target).casefold()]
            if source.stat().st_size == previous.stat().st_size and digest(source) == digest(previous):
                break
            number += 1
            clean = workspace / readable_name(source.name)
            target = clean.with_name(f'{clean.stem} ({number}){clean.suffix}')
        duplicate = str(target).casefold() in occupied
        mapping[str(source)] = str(target)
        if duplicate:
            destination = archive / 'duplicates' / f'{len(moves) + 1} - {readable_name(source.name)}'
        else:
            occupied[str(target).casefold()] = source
            destination = target
        if source != destination:
            moves.append({'source': str(source), 'target': str(destination),
                          'staged': str(staging / str(len(moves))), 'size': source.stat().st_size})
    for source in workspace.rglob('*.part'):
        moves.append({'source': str(source), 'target': str(archive / 'incomplete' / source.relative_to(workspace)),
                      'staged': str(staging / str(len(moves))), 'size': source.stat().st_size})
    directories = [str(p) for p in workspace.iterdir() if p.is_dir()
                   and (p.name == '.mediaflow-tasks' or any(Path(m['source']).is_relative_to(p) for m in moves))]
    return {'mapping': mapping, 'moves': moves, 'directories': directories}


def rewrite(value, mapping):
    """Handle canonical refs, dictionary keys, file URLs and JSON-encoded UI state."""
    # Replace once, longest first. Chained replacements could redirect an old
    # path to a different version when a new name equals another old name.
    variants = {}
    for old, new in mapping.items():
        if old == new:
            continue
        for before, after in ((old, new), (old.replace('\\', '/'), new.replace('\\', '/')),
                              (quote(old.replace('\\', '/'), safe='/:') , quote(new.replace('\\', '/'), safe='/:'))):
            variants[before] = after
    if not variants:
        return value
    pattern = re.compile('|'.join(re.escape(key) for key in sorted(variants, key=len, reverse=True)), re.IGNORECASE)
    replacements = {key.casefold(): item for key, item in variants.items()}

    def replace(match):
        text = match.group(0)
        replacement = replacements[text.casefold()]
        return replacement.lower() if text == text.lower() else replacement

    def visit(item):
        if isinstance(item, dict):
            result = {visit(k): visit(v) for k, v in item.items()}
            if isinstance(result.get('path'), str) and item.get('path') != result['path'] and 'name' in result:
                result['name'] = Path(result['path']).name
            if result.get('path') != item.get('path') and 'mtime_ns' in result and Path(result['path']).is_file():
                result['mtime_ns'] = Path(result['path']).stat().st_mtime_ns
            return result
        if isinstance(item, list):
            return [visit(child) for child in item]
        if not isinstance(item, str):
            return item
        if item[:1] in {'{', '['}:
            try:
                parsed = json.loads(item)
            except ValueError:
                pass
            else:
                updated = visit(parsed)
                return json.dumps(updated, ensure_ascii=False) if updated != parsed else item
        return pattern.sub(replace, item)

    return visit(value)


def require_idle(connection):
    active = connection.execute("SELECT COUNT(*) FROM task WHERE status IN ('pending','running','paused')").fetchone()[0]
    if active:
        raise RuntimeError(f'Stop or finish active tasks before reorganizing ({active} found)')


def recover_downloads(plan, connection):
    """Repair only the known .NA lookup failure, after probing the actual media."""
    from backend.models.media_contracts import MediaReference, TaskArtifact, TaskResult
    from backend.models.task_result_contracts import DownloadOutput, PipelineOutputs
    from backend.services.task_projection import task_artifacts
    from backend.services.video.media_prober import MediaProber
    from backend.services.workspace_outputs import _download_receipt

    recovered = []
    for row in plan['db_before']:
        request = json.loads(row.get('request_params') or 'null') or {}
        steps = request.get('steps', [])
        error = row.get('error') or ''
        if (row['status'] != 'failed' or len(steps) != 1 or steps[0]['step_name'] != 'download'
                or 'File not found: ' not in error or not error.endswith('.NA')):
            continue
        expected = Path(error.split('File not found: ', 1)[1])
        candidates = [Path(new) for old, new in plan['mapping'].items()
                      if Path(old).parent == expected.parent and Path(old).stem == expected.stem
                      and Path(new).suffix.lower() in MEDIA_EXTENSIONS]
        if len(set(candidates)) != 1:
            continue
        path = candidates[0]
        metadata = MediaProber.probe_media(str(path))
        if metadata.duration <= 0 or not metadata.streams:
            raise RuntimeError(f'Cannot confirm completed download: {path}')
        kind = 'video' if any(s.kind == 'video' for s in metadata.streams) else 'audio'
        result = TaskResult(success=True, artifacts=[TaskArtifact(kind=kind, role='output', producer_step='download',
            ref=MediaReference(path=str(path), name=path.name, size=path.stat().st_size,
                media_kind=kind, role='output', origin='task'))],
            outputs=PipelineOutputs(download=DownloadOutput(id=row['id'], title=request.get('task_name') or path.stem,
                duration=metadata.duration, filename=path.name, source_url=steps[0]['params']['url'],
                recovery_strategies=['existing_completed_download'])))
        payload = result.model_dump(mode='json')
        summary = [a.model_dump(mode='json') for a in task_artifacts(request_params=request, result=payload)]
        connection.execute("UPDATE task SET status='completed',progress=100,message_code='pipeline_completed',"
                           "message_params='{}',error=NULL,cancelled=0,checkpoint=NULL,persistence_scope='history',"
                           'result=?,summary_artifacts=?,revision=? WHERE id=?',
                           (json.dumps(payload, ensure_ascii=False), json.dumps(summary, ensure_ascii=False),
                            int(row['revision'] or 0) + 1, row['id']))
        write_json_atomic(_download_receipt(row['id']), {'result': payload,
            'moves': [{'source': str(path), 'target': str(path), 'size': path.stat().st_size}]})
        recovered.append(row['id'])
    plan['recovered_tasks'] = recovered


def prepare(workspace, user_data, archive, staging):
    rows, extras = [], set()
    database = user_data / 'mediaflow.db'
    if database.exists():
        with sqlite3.connect(database) as connection:
            connection.row_factory = sqlite3.Row
            require_idle(connection)
            rows = [dict(row) for row in connection.execute('SELECT * FROM task')]
            for row in rows:
                for artifact in (json.loads(row.get('result') or 'null') or {}).get('artifacts', []):
                    path = Path(artifact['ref']['path']).resolve()
                    if (artifact.get('producer_step') in {'download', 'transcribe', 'translate'} and path.is_file()
                            and not path.is_relative_to(workspace)):
                        extras.add(path)
    plan = plan_files(workspace, archive, staging, extras)
    plan.update({'workspace': str(workspace), 'user_data': str(user_data), 'archive': str(archive),
                 'staging': str(staging), 'phase': 'stage', 'db_before': rows, 'files_before': {},
                 'external_files': [str(path) for path in extras]})
    for path in user_data.glob('*.json'):
        if path.name.startswith('.runtime-migration'):
            continue
        content = path.read_text('utf-8-sig')
        if rewrite(json.loads(content), plan['mapping']) != json.loads(content):
            plan['files_before'][str(path)] = content
    return plan


def apply(plan, journal):
    workspace, archive, staging = (Path(plan[key]).resolve() for key in ('workspace', 'archive', 'staging'))
    user_data = Path(plan['user_data'])
    with sqlite3.connect(user_data / 'mediaflow.db') as connection:
        require_idle(connection)
        for move in plan['moves']:
            source, target, staged = (Path(move[key]).resolve() for key in ('source', 'target', 'staged'))
            if ((not source.is_relative_to(workspace) and str(source) not in plan.get('external_files', []))
                    or not staged.is_relative_to(staging)):
                raise ValueError('Migration source or staging directory is outside the planned roots')
            if not (target.is_relative_to(workspace) or target.is_relative_to(archive)):
                raise ValueError('Migration destination is outside the planned roots')
        if plan['phase'] == 'stage':
            for move in plan['moves']:
                source, staged = Path(move['source']), Path(move['staged'])
                if staged.exists():
                    continue
                if source.stat().st_size != move['size']:
                    raise RuntimeError(f'File changed after planning: {source}')
                staged.parent.mkdir(parents=True, exist_ok=True)
                source.rename(staged)
            plan['phase'] = 'publish'
            write_json_atomic(journal, plan)
        if plan['phase'] == 'publish':
            for move in plan['moves']:
                target, staged = Path(move['target']), Path(move['staged'])
                if staged.exists():
                    if target.exists():
                        raise FileExistsError(target)
                    target.parent.mkdir(parents=True, exist_ok=True)
                    staged.rename(target)
                if not target.is_file() or target.stat().st_size != move['size']:
                    raise RuntimeError(f'Migration output changed: {target}')
            plan['phase'] = 'references'
            write_json_atomic(journal, plan)
        if plan['phase'] == 'references':
            json_columns = {'request_params', 'result', 'checkpoint', 'summary_artifacts', 'execution_spec', 'message_params'}
            with connection:
                for row in plan['db_before']:
                    updates = {}
                    for key in json_columns:
                        if row.get(key) is None:
                            continue
                        old = json.loads(row[key])
                        updated = rewrite(old, plan['mapping'])
                        if old != updated:
                            if key == 'result' and updated and updated.get('outputs', {}).get('download'):
                                media = next((a for a in updated.get('artifacts', []) if a['kind'] in {'video', 'audio'}
                                              and a.get('producer_step') == 'download'), None)
                                if media:
                                    updated['outputs']['download']['filename'] = Path(media['ref']['path']).name
                            updates[key] = json.dumps(updated, ensure_ascii=False)
                    if updates:
                        updates['revision'] = int(row['revision'] or 0) + 1
                        connection.execute('UPDATE task SET ' + ','.join(f'{key}=?' for key in updates) + ' WHERE id=?',
                                           [*updates.values(), row['id']])
                recover_downloads(plan, connection)
            for name, content in plan['files_before'].items():
                write_json_atomic(name, rewrite(json.loads(content), plan['mapping']))
            plan['phase'] = 'directories'
            write_json_atomic(journal, plan)
        if plan['phase'] == 'directories':
            for name in plan['directories']:
                source = Path(name).resolve()
                target = archive / 'old-directories' / source.name
                if source.parent != workspace or not target.resolve().is_relative_to(archive):
                    raise ValueError('Refusing to move an unplanned directory')
                if source.exists():
                    target.parent.mkdir(parents=True, exist_ok=True)
                    source.rename(target)
            plan['phase'] = 'done'
            write_json_atomic(journal, plan)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--resume', type=Path)
    args = parser.parse_args()
    if args.resume:
        journal = args.resume.resolve()
        plan = json.loads(journal.read_text('utf-8'))
        apply(plan, journal)
    else:
        stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
        archive = settings.WORKSPACE_DIR.parent / 'archive' / 'workspace-before-flat' / stamp
        staging = settings.TEMP_DIR / 'workspace-reorganize' / stamp
        plan = prepare(settings.WORKSPACE_DIR.resolve(), settings.USER_DATA_DIR.resolve(), archive, staging)
        journal = settings.USER_DATA_DIR / 'workspace-migrations' / f'{stamp}.json'
        if args.apply:
            if shutil.disk_usage(settings.WORKSPACE_DIR).free < 20 * 1024 * 1024:
                raise RuntimeError('Insufficient free disk space for migration metadata')
            write_json_atomic(journal, plan)
            apply(plan, journal)
    print(json.dumps({'phase': plan['phase'] if args.apply or args.resume else 'dry-run',
                      'files': len(plan['mapping']), 'moves': len(plan['moves']),
                      'duplicates': sum(Path(m['target']).is_relative_to(Path(plan['archive']) / 'duplicates') for m in plan['moves']),
                      'ui_files': len(plan['files_before']), 'archive': plan['archive'], 'journal': str(journal)}, ensure_ascii=False))


if __name__ == '__main__':
    main()
