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
    with sqlite3.connect(user_data / 'mediaflow.db') as connection:
        connection.execute('CREATE TABLE task (id TEXT, status TEXT, revision INTEGER, result TEXT)')
        connection.execute('INSERT INTO task VALUES (?,?,?,?)',
                           ('task', 'completed', 4, json.dumps({'ref': {'path': str(earlier), 'name': earlier.name}})))
    plan = prepare(workspace, user_data, archive, staging)
    journal = user_data / 'journal.json'
    apply(plan, journal)
    assert plan['phase'] == 'done'
    assert (workspace / '演示.srt').read_text('utf-8') == 'latest'
    assert (workspace / '演示 (1).srt').read_text('utf-8') == 'earlier'
    assert not any(p.is_dir() for p in workspace.iterdir())
    assert len(list(archive.rglob('*other.srt'))) == 1
    updated = json.loads(state_file.read_text('utf-8'))
    ref = json.loads(next(iter(updated.values())))
    assert Path(ref['path']).name == ref['name'] == '演示 (1).srt'
    with sqlite3.connect(user_data / 'mediaflow.db') as connection:
        revision, result = connection.execute('SELECT revision,result FROM task').fetchone()
    assert revision == 5 and json.loads(result)['ref']['path'] == ref['path']
    apply(plan, journal)
    assert (workspace / '演示 (1).srt').read_text('utf-8') == 'earlier'


def test_references_replace_once_including_encoded_urls():
    mapping = {'E:\\workspace\\a.srt': 'E:\\workspace\\b.srt', 'E:\\workspace\\b.srt': 'E:\\workspace\\c.srt'}
    assert rewrite('E:\\workspace\\a.srt', mapping) == 'E:\\workspace\\b.srt'
    assert rewrite('file:///E:/workspace/a.srt', mapping) == 'file:///E:/workspace/b.srt'
    assert rewrite('e:/workspace/a.srt', mapping) == 'e:/workspace/b.srt'
