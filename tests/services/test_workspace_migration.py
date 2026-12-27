import json
from pathlib import Path
import sqlite3

from scripts.misc.flatten_workspace import apply, prepare, rewrite


def test_flatten_preserves_versions_and_rewrites_nested_state(output_workspace):
    root = output_workspace
    workspace, user_data, archive, staging = [root / name for name in ('workspace', 'user_data', 'archive', 'stage')]
    workspace.mkdir()
    user_data.mkdir()
    nested = workspace / '.mediaflow-tasks' / 'hash' / 'transcribe'
    nested.mkdir(parents=True)
    alias = workspace / '演示 [123456abcdef].srt'
    alias.write_text('latest', encoding='utf-8')
    earlier = nested / alias.name
    earlier.write_text('earlier', encoding='utf-8')
    duplicate = nested / 'other.srt'
    duplicate.write_text('same', encoding='utf-8')
    (workspace / duplicate.name).write_text('same', encoding='utf-8')
    state = {f'editor:{earlier}': json.dumps({'path': str(earlier), 'name': earlier.name}, ensure_ascii=False)}
    state_file = user_data / 'workspace-state.json'
    state_file.write_text(json.dumps(state), encoding='utf-8')
    external = root / 'elsewhere.mp4'
    external.write_bytes(b'keep')
    for name in ('notes.txt', 'unfinished.part'):
        (nested / name).write_text('keep')
    log = user_data / 'workspace-state.json.journal'
    log.write_text(json.dumps({'format': 'mediaflow-workspace-patch-v1', 'sessionId': 'work', 'revision': 1,
                               'operations': [{'op': 'set', 'path': ['transcriber_snapshot'],
                                               'value': json.dumps({'path': str(earlier)})}]}) + '\n'
                   + json.dumps({'format': 'mediaflow-workspace-replace-v1', 'sessionId': 'work', 'revision': 2,
                                 'state': state}) + '\n')
    receipt = user_data / 'download-results' / 'receipt.json'
    receipt.parent.mkdir()
    receipt.write_text(json.dumps({'result': {}, 'moves': [{'target': str(earlier)}]}))
    with sqlite3.connect(user_data / 'task-files.sqlite3') as db:
        db.execute('CREATE TABLE names (key TEXT, path TEXT, normalized TEXT UNIQUE)')
        db.execute('INSERT INTO names VALUES (?,?,?)', ('key', str(earlier), str(earlier).casefold()))
        db.execute('CREATE TABLE private_files (path TEXT, size INTEGER, modified INTEGER)')
        db.execute('INSERT INTO private_files VALUES (?,0,0)', (str(receipt),))
    with sqlite3.connect(user_data / 'mediaflow.db') as connection:
        connection.execute('CREATE TABLE task (id TEXT, status TEXT, revision INTEGER, result TEXT)')
        connection.execute('INSERT INTO task VALUES (?,?,?,?)',
                           ('task', 'completed', 4, json.dumps({'ref': {'path': str(earlier), 'name': earlier.name}})))
        connection.execute('INSERT INTO task VALUES (?,?,?,?)',
                           ('other', 'completed', 1, json.dumps({'artifacts': [
                               {'producer_step': 'download', 'ref': {'path': str(external)}}]})))
    plan = prepare(workspace, user_data, archive, staging)
    journal = user_data / 'journal.json'
    apply(plan, journal)
    assert plan['phase'] == 'done'
    assert (workspace / '演示.srt').read_text('utf-8') == 'latest'
    assert (workspace / '演示 (1).srt').read_text('utf-8') == 'earlier'
    assert external.read_bytes() == b'keep' and plan['external_files'] == [str(external)]
    assert plan['directories'] == []
    assert all((nested / name).is_file() for name in ('notes.txt', 'unfinished.part'))
    assert len(list(archive.rglob('*other.srt'))) == 1
    updated = json.loads(state_file.read_text('utf-8'))
    ref = json.loads(next(iter(updated.values())))
    assert Path(ref['path']).name == ref['name'] == '演示 (1).srt'
    with sqlite3.connect(user_data / 'mediaflow.db') as connection:
        revision, result = connection.execute('SELECT revision,result FROM task').fetchone()
    patch, replacement = map(json.loads, log.read_text('utf-8').splitlines())
    assert json.loads(patch['operations'][0]['value'])['path'] == ref['path']
    assert replacement['state'] == updated
    assert json.loads(receipt.read_text('utf-8'))['moves'][0]['target'] == ref['path']
    with sqlite3.connect(user_data / 'task-files.sqlite3') as db:
        assert db.execute('SELECT path FROM names').fetchone()[0] == ref['path']
        assert db.execute('SELECT modified FROM private_files').fetchone()[0] == receipt.stat().st_mtime_ns
    assert revision == 5 and json.loads(result)['ref']['path'] == ref['path']
    apply(plan, journal)
    assert (workspace / '演示 (1).srt').read_text('utf-8') == 'earlier'


def test_references_replace_once_including_encoded_urls():
    mapping = {'E:\\workspace\\a.srt': 'E:\\workspace\\b.srt', 'E:\\workspace\\b.srt': 'E:\\workspace\\c.srt'}
    assert rewrite('E:\\workspace\\a.srt', mapping) == 'E:\\workspace\\b.srt'
    assert rewrite('file:///E:/workspace/a.srt', mapping) == 'file:///E:/workspace/b.srt'
    assert rewrite('e:/workspace/a.srt', mapping) == 'e:/workspace/b.srt'


def test_migration_rejects_partial_journal_and_changed_file_before_moving(output_workspace):
    import pytest
    workspace, data, archive, stage = [output_workspace / p for p in ('workspace', 'user_data', 'archive', 'stage')]
    data.mkdir()
    source = workspace / 'old' / 'test.srt'
    source.parent.mkdir(parents=True)
    source.write_text('text')
    log = data / 'workspace-state.json.journal'
    log.write_text('{"partial"')
    with pytest.raises(ValueError):
        prepare(workspace, data, archive, stage)
    log.write_text('')
    plan = prepare(workspace, data, archive, stage)
    source.write_text('changed')
    with pytest.raises(RuntimeError, match='changed'):
        apply(plan, data / 'journal.json')
    assert source.read_text() == 'changed'


def test_migration_preserves_checkpoint_file_identity_across_identical_outputs(output_workspace):
    from backend.services.task_assets import file_identity, verify_identity
    workspace, data, archive, stage = [output_workspace / p for p in ('workspace', 'user_data', 'archive', 'stage')]
    data.mkdir()
    source = workspace / 'old' / 'sample.mp4'
    source.parent.mkdir(parents=True)
    source.write_bytes(b'media')
    (workspace / source.name).write_bytes(b'media')
    recorded = file_identity(source)
    with sqlite3.connect(data / 'mediaflow.db') as db:
        db.execute('CREATE TABLE task (id TEXT, status TEXT, revision INTEGER, checkpoint TEXT)')
        db.execute('INSERT INTO task VALUES (?,?,?,?)',
                   ('task', 'failed', 1, json.dumps({'artifact_identities': [recorded]})))
    plan = prepare(workspace, data, archive, stage)
    assert plan['mapping'][str(source)] != str(workspace / source.name)
    apply(plan, data / 'journal.json')
    with sqlite3.connect(data / 'mediaflow.db') as db:
        identity = json.loads(db.execute('SELECT checkpoint FROM task').fetchone()[0])['artifact_identities'][0]
    assert identity == {**recorded, 'path': plan['mapping'][str(source)]}
    verify_identity(identity)
