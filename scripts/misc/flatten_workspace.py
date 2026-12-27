"""Flatten existing outputs and rewrite persisted references while MediaFlow is stopped.

Dry run: python -m scripts.misc.flatten_workspace
Apply:   python -m scripts.misc.flatten_workspace --apply
Resume:  python -m scripts.misc.flatten_workspace --resume <journal.json>
"""
import argparse
from datetime import datetime
from contextlib import closing, nullcontext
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
from backend.runtime.desktop_control import own_runtime
from backend.utils.atomic_files import write_json_atomic, write_text_atomic


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def plan_files(workspace, archive, staging, protected=frozenset()):
    files = sorted((p for p in workspace.rglob('*') if p.is_file() and p.resolve() == p.absolute()
                    and p.suffix.lower() in MEDIA_EXTENSIONS | SUBTITLE_EXTENSIONS),
                   key=lambda p: (len(p.parts), str(p).casefold()))
    occupied, mapping, moves = {}, {}, []
    for source in files:
        target = workspace / readable_name(source.name)
        number = 0
        while str(target).casefold() in occupied:
            previous = occupied[str(target).casefold()]
            # Task snapshots and reservations retain their own file identity, even for identical bytes.
            if (source not in protected and previous not in protected
                    and source.stat().st_size == previous.stat().st_size and digest(source) == digest(previous)):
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
                          'staged': str(staging / str(len(moves))), 'size': source.stat().st_size,
                          'modified': source.stat().st_mtime_ns, 'file': source.stat().st_ino})
    return {'mapping': mapping, 'moves': moves, 'directories': []}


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
            # Renames preserve file identity. Never adopt a changed file's new timestamp as a baseline.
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
        return pattern.sub(lambda match: replace(match) if not item[match.end():] or item[match.end()] in '?&#|\"\' \n' else match.group(), item)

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
    from backend.services.task_file_index import remember_private
    from backend.services.task_paths import download_receipt_path
    from backend.services.workspace_outputs import _download_digest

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
        write_json_atomic(download_receipt_path(row['id']), {'result': payload,
            'moves': [{'source': str(path), 'target': str(path), 'size': path.stat().st_size, 'sha256': _download_digest(path)}]})
        remember_private(row['id'], download_receipt_path(row['id']))
        recovered.append(row['id'])
    plan['recovered_tasks'] = recovered


def reference_files(user_data):
    for filename in ('workspace-state.json', 'workspace-state.json.journal', 'output-paths.json', 'user_settings.json'):
        path = user_data / filename
        if path.is_file():
            yield path
    yield from (user_data / 'download-results').glob('*.json')


def updated_content(path, content, mapping):
    def encode(value):
        return json.dumps(value, ensure_ascii=False, separators=(',', ':'))

    if path.suffix == '.journal':
        rows = [json.loads(line) for line in content.splitlines() if line.strip()]
        if any(not isinstance(row, dict) or 'sessionId' not in row or 'revision' not in row for row in rows):
            raise ValueError('Invalid workspace journal')
        updated = rewrite(rows, mapping)
        return content if rows == updated else ''.join(encode(row) + '\n' for row in updated)
    parsed = json.loads(content)
    updated = rewrite(parsed, mapping)
    if updated == parsed:
        return content
    if path.parent.name == 'download-results':
        result = updated['result']
        download = (result.get('outputs') or {}).get('download')
        if download and updated['moves']:
            media = next(a for a in result['artifacts'] if a['kind'] in ('audio', 'video'))
            download['filename'] = Path(media['ref']['path']).name
    return encode(updated)


def index_names(user_data):
    path = user_data / 'task-files.sqlite3'
    if not path.is_file():
        return {}
    if path.resolve() != path.absolute():
        raise ValueError('Unexpected file index location')
    with closing(sqlite3.connect(path)) as db:
        return dict(db.execute('SELECT key, path FROM names'))


def update_index(user_data, plan):
    path = user_data / 'task-files.sqlite3'
    if not path.is_file():
        return
    with closing(sqlite3.connect(path)) as db, db:
        for key, old in plan['names_before'].items():
            if old != plan['mapping'].get(old, old):
                db.execute('UPDATE names SET normalized=NULL WHERE key=?', (key,))
        for key, old in plan['names_before'].items():
            new = plan['mapping'].get(old, old)
            if new != old:
                db.execute('UPDATE names SET path=?, normalized=? WHERE key=?', (new, new.casefold(), key))
        for name in plan['files_before']:
            if Path(name).parent.name == 'download-results':
                stat = Path(name).stat()
                db.execute('UPDATE private_files SET size=?,modified=? WHERE path=?',
                           (stat.st_size, stat.st_mtime_ns, name))


def validate_file(path, move):
    stat = path.stat()
    if (stat.st_size, stat.st_mtime_ns, stat.st_ino) != (move['size'], move['modified'], move['file']):
        raise RuntimeError(f'File changed after planning: {path}')


def prepare(workspace, user_data, archive, staging):
    rows, extras = [], set()
    database = user_data / 'mediaflow.db'
    if database.exists():
        with closing(sqlite3.connect(database)) as connection:
            connection.row_factory = sqlite3.Row
            require_idle(connection)
            rows = [dict(row) for row in connection.execute('SELECT * FROM task')]
            for row in rows:
                for artifact in (json.loads(row.get('result') or 'null') or {}).get('artifacts', []):
                    path = Path(artifact['ref']['path']).resolve()
                    if (artifact.get('producer_step') in {'download', 'transcribe', 'translate'} and path.is_file()
                            and not path.is_relative_to(workspace)):
                        extras.add(path)
    names_before = index_names(user_data)
    protected = {Path(name) for name in names_before.values()}
    for row in rows:
        for column, key in (('execution_spec', 'inputs'), ('checkpoint', 'artifact_identities')):
            payload = json.loads(row.get(column) or 'null') or {}
            protected.update(Path(ref['path']) for ref in payload.get(key, []) if ref.get('path'))
    plan = plan_files(workspace, archive, staging, protected)
    plan['names_before'] = names_before
    names = [plan['mapping'].get(old, old).casefold() for old in plan['names_before'].values()]
    if len(names) != len(set(names)):
        raise RuntimeError('Cannot merge outputs with independent task reservations')
    plan.update({'workspace': str(workspace), 'user_data': str(user_data), 'archive': str(archive),
                 'staging': str(staging), 'phase': 'stage', 'db_before': rows, 'files_before': {},
                 'external_files': [str(path) for path in extras]})
    for path in reference_files(user_data):
        if path.resolve() != path.absolute():
            raise ValueError('Reference files cannot be symlinks')
        content = path.read_text('utf-8-sig')
        if updated_content(path, content, plan['mapping']) != content:
            plan['files_before'][str(path)] = content
    return plan


def apply(plan, journal):
    workspace, archive, staging = (Path(plan[key]).resolve() for key in ('workspace', 'archive', 'staging'))
    user_data = Path(plan['user_data'])
    if plan['phase'] == 'done':
        return
    if plan.get('directories') or plan['phase'] not in {'stage', 'publish', 'references'}:
        raise ValueError('Unsupported plan. Re-run the dry run.')
    database = user_data / 'mediaflow.db'
    if database.resolve() != database.absolute():
        raise ValueError('Unexpected database location')
    with closing(sqlite3.connect(database if database.exists() else ':memory:')) as connection:
        if database.exists():
            require_idle(connection)
            revisions = dict(connection.execute('SELECT id, revision FROM task'))
            before = {r['id']: r['revision'] for r in plan['db_before']}
            if revisions != before and (plan['phase'] != 'references' or revisions != plan.get('revisions_after')):
                raise RuntimeError('Task records changed after planning')
        elif plan['db_before']:
            raise RuntimeError('Task database is missing')
        expected = set(reference_files(user_data))
        for name, content in plan['files_before'].items():
            path = Path(name)
            if path not in expected or path.resolve() != path.absolute():
                raise ValueError('Unplanned reference file')
            if path.read_text('utf-8-sig') not in {content, updated_content(path, content, plan['mapping'])}:
                raise RuntimeError(f'Reference changed: {name}')
        reservations = index_names(user_data)
        if reservations != plan['names_before']:
            expected_names = {key: plan['mapping'].get(name, name) for key, name in plan['names_before'].items()}
            if plan['phase'] != 'references' or reservations != expected_names:
                raise RuntimeError('File reservations changed')
        for i, move in enumerate(plan['moves']):
            source, target, staged = (Path(move[key]) for key in ('source', 'target', 'staged'))
            if (any(p.resolve() != p.absolute() for p in (source, target, staged))
                    or not source.is_relative_to(workspace) or staged != staging / str(i)
                    or source.suffix.lower() not in MEDIA_EXTENSIONS | SUBTITLE_EXTENSIONS
                    or target.parent not in {workspace, archive / 'duplicates'}):
                raise ValueError('Unplanned migration path')
            current = staged if staged.exists() else source if plan['phase'] == 'stage' else target
            validate_file(current, move)
            if plan['phase'] == 'stage' and staged.exists() and source.exists():
                raise RuntimeError('Ambiguous migration stage')
        if plan['phase'] == 'stage':
            for move in plan['moves']:
                source, staged = Path(move['source']), Path(move['staged'])
                if staged.exists():
                    continue
                validate_file(source, move)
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
                validate_file(target, move)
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
                if database.exists():
                    plan["revisions_after"] = dict(connection.execute("SELECT id, revision FROM task"))
                    write_json_atomic(journal, plan)
            for name, content in plan['files_before'].items():
                write_text_atomic(name, updated_content(Path(name), content, plan['mapping']))
            update_index(user_data, plan)
            plan['phase'] = 'done'
            write_json_atomic(journal, plan)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--resume', type=Path)
    args = parser.parse_args()
    with own_runtime(settings.RUNTIME_DIR) if args.resume or args.apply else nullcontext():
        run(args)


def run(args):
    if args.resume:
        journal = args.resume.resolve()
        plan = json.loads(journal.read_text('utf-8'))
        stamp = journal.stem
        roots = (settings.WORKSPACE_DIR, settings.USER_DATA_DIR,
                 settings.WORKSPACE_DIR.parent / 'archive' / 'workspace-before-flat' / stamp,
                 settings.TEMP_DIR / 'workspace-reorganize' / stamp)
        if (journal.parent != (settings.USER_DATA_DIR / 'workspace-migrations').resolve()
                or not re.fullmatch(r'\d{8}-\d{6}-\d{6}', stamp)
                or any(Path(plan[key]).absolute() != root.absolute() or root.resolve() != root.absolute()
                       for key, root in zip(('workspace', 'user_data', 'archive', 'staging'), roots))):
            raise ValueError('Journal belongs to a different runtime')
        apply(plan, journal)
    else:
        stamp = datetime.now().strftime('%Y%m%d-%H%M%S-%f')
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
                      'files': len(plan['mapping']), 'moves': plan['moves'], 'external_unchanged': plan['external_files'],
                      'directories_moved': [], 'references': list(plan['files_before']),
                      'duplicates': sum(Path(m['target']).is_relative_to(Path(plan['archive']) / 'duplicates') for m in plan['moves']),
                      'ui_files': len(plan['files_before']), 'archive': plan['archive'], 'journal': str(journal)}, ensure_ascii=False))


if __name__ == '__main__':
    main()
